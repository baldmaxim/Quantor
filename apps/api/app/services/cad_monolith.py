"""Сервис полистового статуса конструктива КР, заданий `cad_monolith` и масок в хранилище."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import math
import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Final

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.contracts.cad_monolith import (
    CadMonolithJobRead,
    CadMonolithMaskElementRead,
    CadMonolithRevisionRead,
    CadMonolithSheetHints,
    CadMonolithSheetMasksRead,
    CadMonolithSheetRead,
    CadMonolithSheetUpdate,
    MonolithPagesFile,
)
from app.core.config import Settings
from app.domain import JobType
from app.errors import DomainError, ErrorCode, not_found
from app.models import DocumentRevision, Job, Project
from app.models.cad_monolith import CadMonolithSheet
from app.services import cad as cad_service
from app.services import cad_pins
from app.services import jobs as jobs_service
from app.storage.base import ObjectNotFoundError, ObjectStorage

MONOLITH_PAGES_JSON: Final = "monolith_pages.json"
RUNNER_NAME: Final = "run_monolith.py"
RESULT_READY: Final = "monolith_ready"

_PINS_SCHEMA: Final = "quantor.cad_engine.pins.v1"
_SHA256_RE: Final = re.compile(r"^[0-9a-f]{64}$")
_VERSION_RE: Final = re.compile(r"^[A-Za-z0-9._-]{1,48}$")
_KNOWN_SHEET_KINDS: Final = frozenset({"vertical", "horizontal", "foundation", "combined"})


def normalize_sheet_kind(kind: str | None) -> str:
    """Привести `sheet.kind` генератора к допустимому значению БД."""
    return kind if kind in _KNOWN_SHEET_KINDS else "unknown"


def normalize_extraction_mode(mode: str | None, sheet_kind: str) -> str:
    """Привести сырой `sheet.mode` генератора `cad_monolith` к допустимому значению БД."""
    if mode == "revit_raster_tiles":
        return "revit_raster_tiles"
    if mode in ("legend", "vector_legend"):
        return "vector_legend"
    if mode in ("slab", "fillzones", "vector_fill") or (
        sheet_kind in ("horizontal", "foundation")
        and mode not in ("hatch", "vector_hatch", "legend", "vector_legend")
    ):
        return "vector_fill"
    return "vector_hatch"


@dataclass(frozen=True, slots=True)
class MonolithParams:
    """Параметры генератора: путь к файлу, sha256 канонического JSON и версия генератора."""

    path: Path
    sha256: str
    generator_version: str


class _StoredMasksPayload(BaseModel):
    """Схема JSON-объекта масок листа, хранимого в MinIO/S3 (ADR-0002)."""

    page_size_pt: list[float]
    rotation: int = 0
    window_pt: list[float] | None = None
    elements: list[CadMonolithMaskElementRead] = Field(default_factory=list)


def runner_path(settings: Settings) -> Path | None:
    """Скрипт монолита: `CAD_MONOLITH_RUNNER` или `<CAD_GENERATORS_ROOT>/cad_monolith/`."""
    explicit = settings.cad_monolith_runner.strip()
    if explicit:
        return Path(explicit)
    root = cad_pins.generators_root(settings)
    return root / "cad_monolith" / RUNNER_NAME if root is not None else None


def _pin_error(detail: str) -> DomainError:
    return DomainError(
        ErrorCode.CAD_ENGINE_UNAVAILABLE, f"Генератор монолита не настроен: {detail}"
    )


def _pin_text(entry: dict[str, object], key: str, pattern: re.Pattern[str]) -> str:
    value = entry.get(key)
    if not isinstance(value, str) or pattern.match(value) is None:
        raise _pin_error(f"поле {key} неверно")
    return value


def _load_monolith_pin(settings: Settings) -> cad_pins.GeneratorPin:
    """Читает закрепление `generators.cad_monolith` из `pins.json`."""
    try:
        pins = json.loads(cad_pins.pins_path(settings).read_bytes())
    except (OSError, ValueError) as error:
        raise _pin_error("pins.json не найден или не читается") from error
    if not isinstance(pins, dict) or pins.get("schema") != _PINS_SCHEMA:
        raise _pin_error("pins.json неизвестной схемы")
    generators = pins.get("generators")
    entry = generators.get("cad_monolith") if isinstance(generators, dict) else None
    if not isinstance(generators, dict) or not isinstance(entry, dict):
        raise _pin_error("в pins.json нет generators.cad_monolith")
    root, params_path = generators.get("path"), entry.get("params_path")
    if not isinstance(root, str) or not isinstance(params_path, str):
        raise _pin_error("не заданы generators.path и params_path")
    try:
        relpath = Path(PurePosixPath(params_path).relative_to(PurePosixPath(root)))
    except ValueError as error:
        raise _pin_error("params_path вне каталога generators.path") from error
    return cad_pins.GeneratorPin(
        generator_version=_pin_text(entry, "generator_version", _VERSION_RE),
        params_relpath=relpath,
        params_sha256=_pin_text(entry, "params_sha256", _SHA256_RE),
        params_canonical_sha256=_pin_text(entry, "params_canonical_sha256", _SHA256_RE),
        floor3d_dxf_version=None,
    )


def load_params(settings: Settings) -> MonolithParams:
    """Версия и sha256 параметров из `pins.json` (`generators.cad_monolith`); нет пина — отказ.

    Файл параметров читает только исполнитель; если он настроен, его байты сверяются с пином.
    """
    pin = _load_monolith_pin(settings)
    path, configured = cad_pins.params_file(settings, settings.cad_monolith_params, pin)
    if configured:
        try:
            actual = hashlib.sha256(path.read_bytes()).hexdigest()
        except OSError as error:
            raise DomainError(
                ErrorCode.CAD_ENGINE_UNAVAILABLE, "Параметры генератора cad_monolith не найдены"
            ) from error
        if actual != pin.params_sha256:
            raise DomainError(
                ErrorCode.CAD_ENGINE_UNAVAILABLE,
                "Генератор cad_monolith в образе не совпадает с пином (pins.json): "
                "параметры другие",
            )
    return MonolithParams(
        path=path, sha256=pin.params_canonical_sha256, generator_version=pin.generator_version
    )


def idempotency_key(
    revision_id: uuid.UUID,
    *,
    params_sha256: str,
    generator_version: str,
    page_indexes: list[int] | None,
) -> str:
    """Та же ревизия, параметры, версия генератора и набор страниц — то же задание."""
    pages = "all" if page_indexes is None else ",".join(str(i) for i in sorted(page_indexes))
    digest = hashlib.sha256(
        "|".join((str(revision_id), params_sha256, generator_version, pages)).encode()
    ).hexdigest()
    return f"cadmonolith:{digest[:48]}"


def normalized_pages(page_indexes: list[int] | None) -> list[int] | None:
    """Страницы (1-based) без повторов по возрастанию; `None` — все страницы PDF."""
    if page_indexes is None:
        return None
    if any(item < 1 for item in page_indexes):
        raise DomainError(ErrorCode.CAD_PARAMS_INVALID, "page_indexes: номера страниц >= 1")
    if len(set(page_indexes)) != len(page_indexes):
        raise DomainError(ErrorCode.CAD_PARAMS_INVALID, "page_indexes: индексы без повторов")
    return sorted(page_indexes)


async def schedule(
    session: AsyncSession,
    *,
    project: Project,
    revision: DocumentRevision,
    page_indexes: list[int] | None,
    force: bool,
    settings: Settings,
    hints: CadMonolithSheetHints | None = None,
    run_ai_review: bool = False,
    max_iterations: int = 3,
) -> Job:
    """Поставить задание `cad_monolith` по исходному PDF ревизии."""
    if not cad_service.is_pdf(revision):
        raise DomainError(ErrorCode.CAD_INPUT_INVALID, "Источник ревизии не PDF")
    pages = normalized_pages(page_indexes)
    if run_ai_review and (pages is None or len(pages) != 1):
        raise DomainError(
            ErrorCode.CAD_PARAMS_INVALID, "ИИ-доработка запускается строго по одному листу"
        )
    params = load_params(settings)
    key = (
        None
        if (force or hints is not None or run_ai_review)
        else idempotency_key(
            revision.id,
            params_sha256=params.sha256,
            generator_version=params.generator_version,
            page_indexes=pages,
        )
    )
    return await jobs_service.enqueue(
        session,
        job_type=JobType.CAD_MONOLITH,
        workspace_id=project.workspace_id,
        project_id=project.id,
        idempotency_key=key,
        payload={
            "revision_id": str(revision.id),
            "page_indexes": pages,
            "params_sha256": params.sha256,
            "generator_version": params.generator_version,
            "engine_version": params.generator_version,
            "hints": None if hints is None else hints.model_dump(mode="json", exclude_none=True),
            "run_ai_review": run_ai_review,
            "max_iterations": max_iterations,
        },
    )


async def latest_job(
    session: AsyncSession,
    *,
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_id: uuid.UUID,
) -> Job | None:
    """Последнее задание `cad_monolith` ревизии в рамках пространства и проекта."""
    stmt = (
        select(Job)
        .where(
            Job.job_type == JobType.CAD_MONOLITH,
            Job.workspace_id == workspace_id,
            Job.project_id == project_id,
            Job.payload["revision_id"].astext == str(revision_id),
        )
        .order_by(Job.created_at.desc(), Job.id)
        .limit(1)
        .execution_options(populate_existing=True)
    )
    return (await session.scalars(stmt)).one_or_none()


def job_to_read(job: Job) -> CadMonolithJobRead:
    """Преобразовать ORM-задание `cad_monolith` в контракт ответа."""
    raw = job.payload.get("page_indexes")
    return CadMonolithJobRead(
        job_id=job.id,
        revision_id=uuid.UUID(str(job.payload["revision_id"])),
        status=job.status.value,
        attempt=job.attempt,
        error_code=job.error_code,
        error_message=job.error_message,
        page_indexes=[int(item) for item in raw] if isinstance(raw, list) else None,
        created_at=job.created_at,
        finished_at=job.finished_at,
    )


def masks_storage_key(
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_id: uuid.UUID,
    job_id: uuid.UUID,
    attempt: int,
    page_index: int,
) -> str:
    """Ключ JSON-файла масок листа в объектном хранилище (ADR-0002)."""
    return (
        f"workspaces/{workspace_id}/projects/{project_id}/revisions/{revision_id}"
        f"/cad_monolith/{job_id}/attempt-{attempt}/p{page_index:04d}.json"
    )


def _extract_elevation_m(values: list[object]) -> float | None:
    """Первая конечная числовая отметка из `sheet.title_elevations`."""
    for item in values:
        if isinstance(item, int | float) and not isinstance(item, bool) and math.isfinite(item):
            return float(item)
        if isinstance(item, dict):
            for key in ("elevation_m", "value_m", "value"):
                candidate = item.get(key)
                if (
                    isinstance(candidate, int | float)
                    and not isinstance(candidate, bool)
                    and math.isfinite(candidate)
                ):
                    return float(candidate)
    return None


@dataclass(frozen=True, slots=True)
class _PreparedPage:
    page_index: int
    status: str
    sheet_kind: str
    extraction_mode: str
    building_keys: list[str]
    title: str | None
    elevation_m: float | None
    counts: dict[str, int]
    areas_m2: dict[str, float]
    mask_key: str | None
    mask_bytes: bytes | None


async def publish_pages(
    session: AsyncSession,
    storage: ObjectStorage,
    *,
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_id: uuid.UUID,
    job_id: uuid.UUID,
    attempt: int,
    document: MonolithPagesFile,
    extra_qa_notes: dict[int, list[str]] | None = None,
    force_needs_review: set[int] | None = None,
) -> tuple[int, dict[int, str]]:
    """Сохранить маски листов в MinIO и атомарно сделать upsert строк `cad_monolith_sheets`.

    Сначала проверяются размеры всех масок, затем загружаются объекты в хранилище, затем
    в savepoint (`begin_nested`) выполняются upsert-запросы. При сбое загруженные объекты
    удаляются, а savepoint откатывается.
    Возвращает `(число опубликованных листов, {page_index: polygons_sha256})`.
    """
    prepared: list[_PreparedPage] = []
    for page_item in document.pages:
        page_index = page_item.page
        mask_elements = [
            CadMonolithMaskElementRead(
                id=element.id,
                element_class=element.element_class,
                area_m2=element.area_m2,
                polygons_pt=element.polygons_pt,
                details=dict(element.details),
            )
            for element in page_item.elements
            if element.polygons_pt
        ]
        mask_key: str | None = None
        mask_bytes: bytes | None = None
        if mask_elements:
            payload = _StoredMasksPayload(
                page_size_pt=list(page_item.diagnostics.page_size_pt),
                rotation=page_item.diagnostics.rotation,
                window_pt=(
                    None
                    if page_item.diagnostics.window_pt is None
                    else list(page_item.diagnostics.window_pt)
                ),
                elements=mask_elements,
            )
            raw_json = payload.model_dump_json().encode("utf-8")
            if len(raw_json) > cad_service.MAX_JSON_ARTIFACT_BYTES:
                raise DomainError(
                    ErrorCode.CAD_ENGINE_FAILED,
                    f"Файл масок листа {page_index} превышает допустимый размер",
                )
            mask_key = masks_storage_key(
                workspace_id, project_id, revision_id, job_id, attempt, page_index
            )
            mask_bytes = raw_json

        sheet_kind = normalize_sheet_kind(page_item.sheet.kind)
        extraction_mode = normalize_extraction_mode(page_item.sheet.mode, sheet_kind)
        building_keys = (
            sorted(str(key) for key in page_item.axes.coord_base.buildings)
            if page_item.axes is not None and page_item.axes.coord_base is not None
            else []
        )
        title = page_item.sheet.title[:500] if page_item.sheet.title is not None else None
        elevation_m = _extract_elevation_m(page_item.sheet.title_elevations)
        counts = {cls_name: int(total.n) for cls_name, total in page_item.totals.items()}
        areas_m2 = {
            cls_name: float(total.area_m2)
            for cls_name, total in page_item.totals.items()
            if total.area_m2 is not None
        }
        prepared.append(
            _PreparedPage(
                page_index=page_index,
                status=page_item.status,
                sheet_kind=sheet_kind,
                extraction_mode=extraction_mode,
                building_keys=building_keys,
                title=title,
                elevation_m=elevation_m,
                counts=counts,
                areas_m2=areas_m2,
                mask_key=mask_key,
                mask_bytes=mask_bytes,
            )
        )

    uploaded_keys: list[str] = []
    polygons_sha256: dict[int, str] = {}
    stored_keys: dict[int, str] = {}
    try:
        for item in prepared:
            if item.mask_key is not None and item.mask_bytes is not None:
                stored = await storage.put_bytes(
                    item.mask_key,
                    item.mask_bytes,
                    content_type="application/json",
                    original_filename=f"p{item.page_index:04d}.json",
                )
                uploaded_keys.append(stored.key)
                stored_keys[item.page_index] = stored.key
                polygons_sha256[item.page_index] = stored.sha256

        now = datetime.now(UTC)
        async with session.begin_nested():
            for item in prepared:
                storage_key = stored_keys.get(item.page_index)
                page_force_review = bool(
                    force_needs_review and item.page_index in force_needs_review
                )
                page_notes = (
                    extra_qa_notes.get(item.page_index) if extra_qa_notes is not None else None
                )
                computed_status = (
                    "ready"
                    if (item.status == "ok" and storage_key is not None and not page_force_review)
                    else "needs_review"
                )
                existing = (
                    await session.scalars(
                        select(CadMonolithSheet)
                        .where(
                            CadMonolithSheet.revision_id == revision_id,
                            CadMonolithSheet.page_index == item.page_index,
                        )
                        .with_for_update()
                        .execution_options(populate_existing=True)
                    )
                ).one_or_none()
                if existing is not None:
                    mask_status = (
                        "approved"
                        if existing.mask_status == "approved" and computed_status == "ready"
                        else computed_status
                    )
                    existing.sheet_kind = item.sheet_kind
                    existing.extraction_mode = item.extraction_mode
                    existing.mask_status = mask_status
                    existing.building_keys = item.building_keys
                    existing.title = item.title
                    existing.elevation_m = item.elevation_m
                    existing.counts = item.counts
                    existing.areas_m2 = item.areas_m2
                    existing.polygons_storage_key = storage_key
                    if page_notes is not None:
                        existing.qa_notes = list(page_notes)
                    existing.updated_at = now
                else:
                    session.add(
                        CadMonolithSheet(
                            workspace_id=workspace_id,
                            project_id=project_id,
                            revision_id=revision_id,
                            page_index=item.page_index,
                            sheet_kind=item.sheet_kind,
                            extraction_mode=item.extraction_mode,
                            mask_status=computed_status,
                            building_keys=item.building_keys,
                            title=item.title,
                            elevation_m=item.elevation_m,
                            counts=item.counts,
                            areas_m2=item.areas_m2,
                            polygons_storage_key=storage_key,
                            qa_notes=list(page_notes) if page_notes else [],
                            updated_at=now,
                        )
                    )
            await session.flush()
    except Exception:
        for key in uploaded_keys:
            with contextlib.suppress(Exception):
                await storage.delete(key)
        raise

    return len(prepared), polygons_sha256


def sheet_to_read(row: CadMonolithSheet) -> CadMonolithSheetRead:
    """Преобразовать ORM-запись листа монолита в контракт ответа."""
    return CadMonolithSheetRead(
        id=row.id,
        revision_id=row.revision_id,
        page_index=row.page_index,
        sheet_kind=row.sheet_kind,
        extraction_mode=row.extraction_mode,
        mask_status=row.mask_status,
        building_keys=list(row.building_keys),
        title=row.title,
        elevation_m=row.elevation_m,
        counts=dict(row.counts),
        areas_m2=dict(row.areas_m2),
        has_masks=bool(row.polygons_storage_key),
        qa_notes=list(row.qa_notes),
        updated_at=row.updated_at,
    )


async def list_revision_sheets(
    session: AsyncSession,
    *,
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_id: uuid.UUID,
) -> CadMonolithRevisionRead:
    """Вернуть сводку, список листов монолита и последнее задание ревизии."""
    stmt = (
        select(CadMonolithSheet)
        .where(
            CadMonolithSheet.workspace_id == workspace_id,
            CadMonolithSheet.project_id == project_id,
            CadMonolithSheet.revision_id == revision_id,
        )
        .order_by(CadMonolithSheet.page_index.asc())
    )
    rows = list((await session.scalars(stmt)).all())
    latest = await latest_job(
        session, workspace_id=workspace_id, project_id=project_id, revision_id=revision_id
    )
    ready_count = sum(1 for row in rows if row.mask_status == "ready")
    review_count = sum(1 for row in rows if row.mask_status == "needs_review")
    approved_count = sum(1 for row in rows if row.mask_status == "approved")
    failed_count = sum(1 for row in rows if row.mask_status == "failed")
    return CadMonolithRevisionRead(
        revision_id=revision_id,
        total_sheets=len(rows),
        ready_count=ready_count,
        review_count=review_count,
        approved_count=approved_count,
        failed_count=failed_count,
        sheets=[sheet_to_read(row) for row in rows],
        latest_job=None if latest is None else job_to_read(latest),
    )


async def get_sheet(
    session: AsyncSession,
    *,
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_id: uuid.UUID,
    page_index: int,
) -> CadMonolithSheet | None:
    """Найти запись листа монолита по пространству, проекту, ревизии и номеру страницы (1-based)."""
    stmt = select(CadMonolithSheet).where(
        CadMonolithSheet.workspace_id == workspace_id,
        CadMonolithSheet.project_id == project_id,
        CadMonolithSheet.revision_id == revision_id,
        CadMonolithSheet.page_index == page_index,
    )
    return (await session.scalars(stmt)).one_or_none()


async def _read_storage_bytes(storage: ObjectStorage, key: str) -> bytes:
    """Потоково прочитать JSON-артефакт масок с ограничением размера в памяти."""
    stat = await storage.stat(key)
    if stat.size > cad_service.MAX_JSON_ARTIFACT_BYTES:
        raise DomainError(
            ErrorCode.VALIDATION_FAILED, "Файл масок листа превышает допустимый размер"
        )
    chunks: list[bytes] = []
    total = 0
    async for chunk in storage.iter_stream(key):
        total += len(chunk)
        if total > cad_service.MAX_JSON_ARTIFACT_BYTES:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED, "Файл масок листа превышает допустимый размер"
            )
        chunks.append(chunk)
    return b"".join(chunks)


async def read_sheet_masks(
    session: AsyncSession,
    storage: ObjectStorage,
    *,
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_id: uuid.UUID,
    page_index: int,
) -> CadMonolithSheetMasksRead:
    """Прочитать полигоны масок листа из объектного хранилища по ключу записи."""
    sheet = await get_sheet(
        session,
        workspace_id=workspace_id,
        project_id=project_id,
        revision_id=revision_id,
        page_index=page_index,
    )
    if sheet is None or not sheet.polygons_storage_key:
        raise not_found("Маски листа монолита")
    try:
        raw = await _read_storage_bytes(storage, sheet.polygons_storage_key)
    except ObjectNotFoundError as exc:
        raise not_found("Маски листа монолита") from exc
    try:
        payload = await asyncio.to_thread(_StoredMasksPayload.model_validate_json, raw)
    except ValidationError as exc:
        raise DomainError(
            ErrorCode.VALIDATION_FAILED, "Повреждённый JSON масок листа монолита"
        ) from exc
    return CadMonolithSheetMasksRead(
        revision_id=sheet.revision_id,
        page_index=sheet.page_index,
        sheet_kind=sheet.sheet_kind,
        mask_status=sheet.mask_status,
        page_size_pt=payload.page_size_pt,
        rotation=payload.rotation,
        window_pt=payload.window_pt,
        elements=payload.elements,
    )


async def update_sheet(
    session: AsyncSession,
    *,
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_id: uuid.UUID,
    page_index: int,
    body: CadMonolithSheetUpdate,
) -> CadMonolithSheetRead:
    """Обновить статус проверки и замечания по листу монолита."""
    sheet = await get_sheet(
        session,
        workspace_id=workspace_id,
        project_id=project_id,
        revision_id=revision_id,
        page_index=page_index,
    )
    if sheet is None:
        raise not_found("Лист монолита")
    if body.mask_status == "approved" and (
        not sheet.polygons_storage_key or sheet.mask_status in ("failed", "pending")
    ):
        raise DomainError(
            ErrorCode.VALIDATION_FAILED,
            "Нельзя принять маску листа без готовых полигонов или при ошибке распознавания",
        )
    sheet.mask_status = body.mask_status
    if body.qa_notes is not None:
        sheet.qa_notes = list(body.qa_notes)
    sheet.updated_at = datetime.now(UTC)
    await session.flush()
    return sheet_to_read(sheet)
