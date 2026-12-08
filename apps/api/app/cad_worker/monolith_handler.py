"""Тело задания `cad_monolith`: исходный PDF ревизии -> run_monolith.py -> маски (ADR-0002).

CLI не импортируется: он работает подпроцессом интерпретатора движка (`-I`, пустое окружение,
новая группа процессов, пределы времени и памяти):

    <python> -I run_monolith.py --pdf <source.pdf> [--pages N1 N2 ...] \
        --params <v1.json> --out <out_dir>

Номера страниц `--pages` — 1-based (`>= 1`). Выходной файл: `<out_dir>/monolith_pages.json`
(схема `cad_monolith.pages.v1`). Код выхода 2 — ошибка входа, причина JSON `{"code", "message"}`
в stderr. Параметры и версия — пин генератора `cad_monolith` из `pins.json`.

Результат публикуется после сверки контракта и под блокировкой строки задания: артефакт
`monolith_pages.json`, полистовые маски в ObjectStorage и upsert строк `cad_monolith_sheets`.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import shutil
import tempfile
import uuid
from pathlib import Path
from typing import Any, Final

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.cad_worker import monolith_ai_review
from app.cad_worker.handler import (
    CadError,
    _discard,
    _download,
    _fail,
    _run_while_owned,
    _sha256,
    _still_owned,
    _upload,
)
from app.cad_worker.mep_handler import _generator_failure, _read_json_file
from app.contracts.cad_monolith import (
    MONOLITH_PAGES_SCHEMA,
    CadMonolithSheetHints,
    MonolithPageFile,
    MonolithPagesFile,
)
from app.core.config import Settings
from app.core.logging import get_logger
from app.domain import JobStatus, JobType
from app.errors import DomainError, ErrorCode
from app.models import DocumentRevision, Job
from app.services import cad as cad_service
from app.services import cad_monolith, cad_progress
from app.services import jobs as jobs_service
from app.storage.base import ObjectNotFoundError, ObjectStorage, StorageUnavailableError

log = get_logger(__name__)

_ACCEPTED_SCALE_SOURCES: Final = frozenset({"dimension_chains", "axis_grid"})
_ACCEPTED_SCALE_STATUS: Final = "dimension_checks_passed"
_SCALE_REL_TOLERANCE: Final = 1e-3


def _requested_pages(job: Job) -> list[int] | None:
    """Страницы из задания (1-based): `None` — все; иное — список уникальных int >= 1."""
    raw = job.payload.get("page_indexes")
    if raw is None:
        return None
    if (
        not isinstance(raw, list)
        or not raw
        or not all(type(item) is int and item >= 1 for item in raw)
        or len(set(raw)) != len(raw)
    ):
        raise CadError(ErrorCode.CAD_PARAMS_INVALID, "страницы монолита заданы неверно")
    return [int(item) for item in raw]


def _requested_hints(job: Job) -> CadMonolithSheetHints | None:
    """Подсказки листа из задания (`None`, если не заданы)."""
    raw = job.payload.get("hints")
    if raw is None:
        return None
    try:
        return CadMonolithSheetHints.model_validate(raw)
    except ValidationError as error:
        raise CadError(ErrorCode.CAD_PARAMS_INVALID, "подсказки монолита заданы неверно") from error


def _requested_max_iterations(job: Job) -> int:
    raw = job.payload.get("max_iterations", 3)
    if type(raw) is not int or not 1 <= raw <= 5:
        raise CadError(ErrorCode.CAD_PARAMS_INVALID, "max_iterations должен быть целым от 1 до 5")
    return raw


def _hints_non_empty(hints: CadMonolithSheetHints | None) -> bool:
    return hints is not None and bool(
        hints.exclude_bboxes_pt
        or hints.missing_wall_bboxes_pt
        or hints.close_gap_px is not None
        or hints.max_cell_m2 is not None
    )


def _write_hints_file(path: Path, hints: CadMonolithSheetHints) -> Path:
    path.write_text(
        json.dumps(hints.model_dump(mode="json", exclude_none=True), ensure_ascii=False),
        encoding="utf-8",
    )
    return path


def _sanitize_note(text: str) -> str:
    """Убрать NUL-байты (`\\x00`), которые не принимает PostgreSQL JSONB."""
    return text.replace("\x00", "").strip()


def _clear_dir(directory: Path) -> None:
    for entry in directory.iterdir():
        if entry.is_dir() and not entry.is_symlink():
            shutil.rmtree(entry)
        else:
            entry.unlink()


def _sheet_summary(
    page_item: MonolithPageFile, current_hints: CadMonolithSheetHints
) -> dict[str, object]:
    return {
        "page": page_item.page,
        "status": page_item.status,
        "sheet_kind": page_item.sheet.kind,
        "extraction_mode": page_item.sheet.mode,
        "title": page_item.sheet.title,
        "totals": {
            key: {"n": total.n, "area_m2": total.area_m2} for key, total in page_item.totals.items()
        },
        "elements_count": len(page_item.elements),
        "page_size_pt": list(page_item.diagnostics.page_size_pt),
        "rotation": page_item.diagnostics.rotation,
        "current_hints": current_hints.model_dump(mode="json", exclude_none=True),
    }


async def _read_scale_artifact_bytes(
    storage: ObjectStorage,
    *,
    key: str,
    expected_sha256: object,
) -> bytes | None:
    """Прочитать `scale.json` из хранилища в пределах лимита JSON-артефактов и сверить sha256."""
    try:
        stat = await storage.stat(key)
    except ObjectNotFoundError:
        return None
    if stat.size > cad_service.MAX_JSON_ARTIFACT_BYTES:
        return None
    chunks: list[bytes] = []
    size = 0
    try:
        async for chunk in storage.iter_stream(key):
            size += len(chunk)
            if size > cad_service.MAX_JSON_ARTIFACT_BYTES:
                return None
            chunks.append(chunk)
    except ObjectNotFoundError:
        return None
    data = b"".join(chunks)
    if (
        not isinstance(expected_sha256, str)
        or not expected_sha256
        or hashlib.sha256(data).hexdigest() != expected_sha256
    ):
        return None
    return data


def _confirmed_scale_factor(raw: bytes) -> float | None:
    """Вернуть `mm_per_pdf_point_fitted`, если `scale.json` подтверждён по цепочкам/сетке осей."""
    try:
        parsed = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(parsed, dict):
        return None
    if parsed.get("status") != _ACCEPTED_SCALE_STATUS:
        return None
    if parsed.get("source") not in _ACCEPTED_SCALE_SOURCES:
        return None
    fitted = parsed.get("mm_per_pdf_point_fitted")
    if isinstance(fitted, bool) or not isinstance(fitted, int | float):
        return None
    value = float(fitted)
    return value if math.isfinite(value) and value > 0.0 else None


def _write_scale_file(target_dir: Path, page_num: int, data: bytes) -> Path:
    target_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    scale_path = target_dir / f"p{page_num:04d}_scale.json"
    scale_path.write_bytes(data)
    return scale_path


async def _download_page_scales(
    session: AsyncSession,
    storage: ObjectStorage,
    *,
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_id: uuid.UUID,
    pages: list[int] | None,
    target_dir: Path,
) -> dict[int, Path]:
    """Собрать подтверждённые `scale.json` страниц из последних `cad_pdf_convert` ревизии.

    Номера страниц в возвращаемом словаре — 1-based (как `--scale PAGE=ПУТЬ` в `run_monolith.py`).
    Для каждой страницы берётся только последнее успешное преобразование, покрывающее эту страницу:
    старые преобразования не перебираются. Если у нескольких видов одного листа подтверждённые
    масштабы расходятся больше 0.1 %, страница остаётся без `--scale`.
    """
    convert_jobs = (
        (
            await session.execute(
                select(Job)
                .where(
                    Job.workspace_id == workspace_id,
                    Job.project_id == project_id,
                    Job.job_type == JobType.CAD_PDF_CONVERT,
                    Job.status == JobStatus.SUCCEEDED,
                    Job.payload["revision_id"].astext == str(revision_id),
                )
                .order_by(Job.created_at.desc(), Job.id.desc())
            )
        )
        .scalars()
        .all()
    )
    wanted = set(pages) if pages is not None else None
    seen_pages: set[int] = set()
    scale_files: dict[int, Path] = {}
    for convert_job in convert_jobs:
        if wanted is not None and seen_pages >= wanted:
            break
        result = cad_service.current_result(convert_job)
        attempt = result.get("attempt")
        raw_pages = result.get("pages")
        if type(attempt) is not int or not isinstance(raw_pages, list):
            continue
        for page_entry in raw_pages:
            if not isinstance(page_entry, dict):
                continue
            page_index = page_entry.get("index")
            if type(page_index) is not int or page_index < 0:
                continue
            page_num = page_index + 1
            if wanted is not None and page_num not in wanted:
                continue
            if page_num in seen_pages:
                continue
            seen_pages.add(page_num)

            views = page_entry.get("views")
            if not isinstance(views, list):
                continue
            candidates: list[tuple[float, bytes]] = []
            for view in views:
                if not isinstance(view, dict):
                    continue
                view_no = view.get("view")
                if (
                    type(view_no) is not int
                    or view.get("scale_status") != _ACCEPTED_SCALE_STATUS
                    or view.get("scale_source") not in _ACCEPTED_SCALE_SOURCES
                ):
                    continue
                try:
                    name = f"{cad_service.view_folder(page_index, view_no)}/scale.json"
                except ValueError:
                    continue
                artifact = cad_service.find_artifact(convert_job, name, attempt)
                if artifact is None:
                    continue
                key = cad_service.artifact_storage_key(revision_id, convert_job.id, attempt, name)
                if artifact.get("key") != key:
                    continue
                raw = await _read_scale_artifact_bytes(
                    storage, key=key, expected_sha256=artifact.get("sha256")
                )
                if raw is None:
                    continue
                factor = _confirmed_scale_factor(raw)
                if factor is not None:
                    candidates.append((factor, raw))
            if not candidates:
                continue
            factors = [item[0] for item in candidates]
            if max(factors) / min(factors) - 1.0 > _SCALE_REL_TOLERANCE:
                continue
            scale_files[page_num] = await asyncio.to_thread(
                _write_scale_file, target_dir, page_num, candidates[0][1]
            )
    return scale_files


def _argv(
    settings: Settings,
    *,
    source: Path,
    params: Path,
    out_dir: Path,
    pages: list[int] | None,
    scale_files: dict[int, Path] | None = None,
    hints_file: Path | None = None,
    render_overlay_dir: Path | None = None,
) -> list[str]:
    python, runner = settings.cad_engine_python.strip(), cad_monolith.runner_path(settings)
    if not python or runner is None or not (Path(python).is_file() and runner.is_file()):
        raise CadError(ErrorCode.CAD_ENGINE_UNAVAILABLE, "генератор монолита не настроен")
    scale_args: list[str] = []
    for page_num, scale_path in sorted((scale_files or {}).items()):
        scale_args.extend(("--scale", f"{page_num}={scale_path}"))
    return [
        python,
        "-I",
        str(runner),
        "--pdf",
        str(source),
        *(["--pages", *(str(index) for index in pages)] if pages else []),
        *scale_args,
        "--params",
        str(params),
        "--out",
        str(out_dir),
        *(["--hints", str(hints_file)] if hints_file is not None else []),
        *(["--render-overlay", str(render_overlay_dir)] if render_overlay_dir is not None else []),
    ]


def _has_nul(value: object) -> bool:
    """Символ `\\u0000` в любой строке (в том числе в ключах) — PostgreSQL его не принимает."""
    if isinstance(value, str):
        return "\x00" in value
    if isinstance(value, list):
        return any(_has_nul(item) for item in value)
    if isinstance(value, dict):
        return any(_has_nul(key) or _has_nul(item) for key, item in value.items())
    return False


def _verified_output(
    out_dir: Path, pages: list[int] | None, generator_version: object
) -> tuple[list[dict[str, Any]], MonolithPagesFile]:
    """Проверка `<out_dir>/monolith_pages.json`: путь, размер, схема, версия, страницы."""
    path = out_dir / cad_monolith.MONOLITH_PAGES_JSON
    if path.is_symlink() or not path.is_file():
        raise CadError(ErrorCode.CAD_ENGINE_FAILED, "CLI не создал monolith_pages.json")
    if not path.resolve().is_relative_to(out_dir.resolve()):
        raise CadError(ErrorCode.CAD_ENGINE_FAILED, "CLI выдал файл вне контракта")
    if path.stat().st_size > cad_service.MAX_JSON_ARTIFACT_BYTES:
        raise CadError(
            ErrorCode.CAD_ENGINE_FAILED, "monolith_pages.json больше допустимого размера"
        )
    raw = _read_json_file(path)
    if raw.get("schema") != MONOLITH_PAGES_SCHEMA or _has_nul(raw):
        raise CadError(ErrorCode.CAD_ENGINE_FAILED, "monolith_pages.json вне контракта")
    try:
        document = MonolithPagesFile.model_validate(raw)
    except ValidationError as error:
        raise CadError(ErrorCode.CAD_ENGINE_FAILED, "monolith_pages.json вне контракта") from error
    if document.generator_version != generator_version:
        raise CadError(
            ErrorCode.CAD_ENGINE_FAILED, "monolith_pages.json выдан другой версией генератора"
        )
    seen_pages: set[int] = set()
    for item in document.pages:
        if item.page in seen_pages:
            raise CadError(
                ErrorCode.CAD_ENGINE_FAILED,
                "monolith_pages.json содержит повторяющиеся страницы",
            )
        seen_pages.add(item.page)
    if pages is not None and any(item.page not in pages for item in document.pages):
        raise CadError(
            ErrorCode.CAD_ENGINE_FAILED, "monolith_pages.json содержит страницы вне задания"
        )
    return [{"name": path.name, "sha256": _sha256(path), "size": path.stat().st_size}], document


async def execute_cad_monolith(
    session: AsyncSession, job: Job, storage: ObjectStorage, settings: Settings
) -> Job:
    revision_id = job.payload.get("revision_id")
    revision = (
        await session.get(DocumentRevision, uuid.UUID(revision_id))
        if isinstance(revision_id, str)
        else None
    )
    if revision is None or job.workspace_id is None or job.project_id is None:
        return await _fail(session, job, CadError(ErrorCode.CAD_PARAMS_INVALID, "нет ревизии"))
    workspace_id, project_id = job.workspace_id, job.project_id

    owner, attempt = job.worker_id, job.attempt
    await jobs_service.start(session, job=job, stage=JobType.CAD_MONOLITH.value)
    job.payload = cad_progress.begin_attempt(job.payload, attempt, cad_progress.now())
    await session.commit()

    attempt_dir: Path | None = None
    artifacts: list[dict[str, Any]] = []
    try:
        pages = _requested_pages(job)
        hints = _requested_hints(job)
        run_ai_review = bool(job.payload.get("run_ai_review", False))
        max_iterations = _requested_max_iterations(job)
        if run_ai_review and (pages is None or len(pages) != 1):
            raise CadError(
                ErrorCode.CAD_PARAMS_INVALID, "ИИ-доработка запускается строго по одному листу"
            )
        work_root = Path(settings.cad_work_root or Path(tempfile.gettempdir()) / "quantor-cad")
        await asyncio.to_thread(work_root.mkdir, parents=True, exist_ok=True, mode=0o700)
        attempt_dir = Path(tempfile.mkdtemp(prefix=f"{job.id}-attempt-{attempt}-", dir=work_root))
        for sub in ("in", "out"):
            (attempt_dir / sub).mkdir(parents=True, mode=0o700)
        job.payload = cad_progress.phase_event(
            job.payload,
            attempt,
            "download",
            "Исходный PDF ревизии: чтение из хранилища и сверка SHA256",
            cad_progress.now(),
        )
        await session.commit()
        pdf = attempt_dir / "in" / "source.pdf"
        await _download(storage, revision, pdf)

        try:
            params = cad_monolith.load_params(settings)
        except DomainError as error:
            raise CadError(ErrorCode.CAD_ENGINE_UNAVAILABLE, error.detail) from error
        try:
            raw_params = params.path.read_bytes()
            params_valid = cad_service.params_sha256(json.loads(raw_params)) == params.sha256
        except OSError as error:
            raise CadError(
                ErrorCode.CAD_ENGINE_UNAVAILABLE, "параметры генератора монолита не читаются"
            ) from error
        except ValueError as error:
            raise CadError(
                ErrorCode.CAD_PARAMS_INVALID, "параметры генератора монолита не разобраны"
            ) from error
        if (
            not params_valid
            or params.sha256 != job.payload.get("params_sha256")
            or params.generator_version != job.payload.get("generator_version")
        ):
            raise CadError(ErrorCode.CAD_PARAMS_INVALID, "параметры или версия генератора изменены")
        params_file = attempt_dir / "in" / "params.json"
        params_file.write_bytes(raw_params)

        scale_files = await _download_page_scales(
            session,
            storage,
            workspace_id=workspace_id,
            project_id=project_id,
            revision_id=revision.id,
            pages=pages,
            target_dir=attempt_dir / "in" / "scales",
        )
        if scale_files:
            log.info(
                "cad_monolith_scales_attached",
                job_id=str(job.id),
                scale_pages=sorted(scale_files),
            )

        out_dir = attempt_dir / "out"
        hints_path = attempt_dir / "in" / "hints.json"
        extra_qa_notes: dict[int, list[str]] | None = None
        force_needs_review: set[int] | None = None

        if run_ai_review and pages is not None and len(pages) == 1:
            target_page = pages[0]
            current_hints = hints if hints is not None else CadMonolithSheetHints()
            overlays_dir = attempt_dir / "overlays"
            overlays_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
            page_notes: list[str] = []
            needs_review_pages: set[int] = set()
            files: list[dict[str, Any]] = []
            document: MonolithPagesFile | None = None

            for iteration in range(1, max_iterations + 1):
                if iteration > 1:
                    _clear_dir(out_dir)
                    _clear_dir(overlays_dir)
                job.payload = cad_progress.phase_event(
                    job.payload,
                    attempt,
                    f"ai_loop_iter_{iteration}",
                    f"ИИ-доработка листа: круг {iteration}/{max_iterations}",
                    cad_progress.now(),
                )
                await session.commit()
                active_hints_file = (
                    _write_hints_file(hints_path, current_hints)
                    if _hints_non_empty(current_hints)
                    else None
                )
                outcome = await _run_while_owned(
                    session,
                    job,
                    owner,
                    attempt,
                    _argv(
                        settings,
                        source=pdf,
                        params=params_file,
                        out_dir=out_dir,
                        pages=pages,
                        scale_files=scale_files,
                        hints_file=active_hints_file,
                        render_overlay_dir=overlays_dir,
                    ),
                    limit_seconds=float(settings.cad_total_timeout_seconds),
                    poll_interval=settings.worker_heartbeat_interval_seconds,
                    memory_limit_mb=settings.cad_max_memory_mb,
                )
                if outcome is None:
                    log.warning("cad_lease_lost", job_id=str(job.id))
                    return job
                code, output = outcome
                if code != 0:
                    raise _generator_failure(code, output)
                files, document = _verified_output(
                    out_dir, pages, job.payload.get("generator_version")
                )
                if not await _still_owned(session, job, owner, attempt):
                    log.warning("cad_lease_lost", job_id=str(job.id))
                    return job

                clean_png = overlays_dir / f"p{target_page:04d}_clean.png"
                overlay_png = overlays_dir / f"p{target_page:04d}_overlay.png"
                page_item = next((p for p in document.pages if p.page == target_page), None)
                if page_item is None or not clean_png.is_file() or not overlay_png.is_file():
                    page_notes.append(
                        "ИИ-проверка пропущена: генератор не создал изображения наложения листа"
                    )
                    break

                report = await monolith_ai_review.run_monolith_ai_review(
                    clean_png,
                    overlay_png,
                    _sheet_summary(page_item, current_hints),
                    project_id=project_id,
                    iteration=iteration,
                    max_iterations=max_iterations,
                    settings=settings,
                )
                if not await _still_owned(session, job, owner, attempt):
                    log.warning("cad_lease_lost", job_id=str(job.id))
                    return job
                if report is None:
                    page_notes.append("ИИ-проверка не настроена в окружении")
                    break

                clean_summary = _sanitize_note(report.summary)
                if report.verdict == "clean":
                    page_notes.append(f"ИИ-петля ({iteration} кр.): clean — {clean_summary}")
                    break

                try:
                    updated_hints, added_count = monolith_ai_review.merge_findings_into_hints(
                        current_hints,
                        report.findings,
                        page_size_pt=page_item.diagnostics.page_size_pt,
                        rotation=page_item.diagnostics.rotation,
                    )
                except ValueError as error:
                    needs_review_pages.add(target_page)
                    page_notes.append(
                        f"ИИ-петля ({iteration} кр.): некорректная геометрия страницы "
                        f"({_sanitize_note(str(error))}) — {clean_summary}"
                    )
                    for finding in report.findings:
                        page_notes.append(f"[{finding.kind}] {_sanitize_note(finding.note)}")
                    break

                if added_count == 0 or iteration == max_iterations:
                    needs_review_pages.add(target_page)
                    reason = (
                        "нет новых рамок"
                        if added_count == 0
                        else f"достигнут лимит {max_iterations} кр."
                    )
                    page_notes.append(
                        f"ИИ-петля ({iteration} кр., {reason}): needs_correction — {clean_summary}"
                    )
                    for finding in report.findings:
                        page_notes.append(f"[{finding.kind}] {_sanitize_note(finding.note)}")
                    break

                current_hints = updated_hints
                _write_hints_file(hints_path, current_hints)

            if document is None:
                raise CadError(
                    ErrorCode.CAD_ENGINE_FAILED, "ИИ-петля не получила результат генератора"
                )
            if page_notes:
                extra_qa_notes = {target_page: page_notes}
            if needs_review_pages:
                force_needs_review = needs_review_pages
        else:
            job.payload = cad_progress.phase_event(
                job.payload,
                attempt,
                "worker",
                "Распознавание конструктива и масок монолита КР по PDF",
                cad_progress.now(),
            )
            await session.commit()
            active_hints_file = (
                _write_hints_file(hints_path, hints)
                if hints is not None and _hints_non_empty(hints)
                else None
            )
            outcome = await _run_while_owned(
                session,
                job,
                owner,
                attempt,
                _argv(
                    settings,
                    source=pdf,
                    params=params_file,
                    out_dir=out_dir,
                    pages=pages,
                    scale_files=scale_files,
                    hints_file=active_hints_file,
                ),
                limit_seconds=float(settings.cad_total_timeout_seconds),
                poll_interval=settings.worker_heartbeat_interval_seconds,
                memory_limit_mb=settings.cad_max_memory_mb,
            )
            if outcome is None:
                log.warning("cad_lease_lost", job_id=str(job.id))
                return job
            code, output = outcome
            if code != 0:
                raise _generator_failure(code, output)
            files, document = _verified_output(out_dir, pages, job.payload.get("generator_version"))
            if not await _still_owned(session, job, owner, attempt):
                log.warning("cad_lease_lost", job_id=str(job.id))
                return job

        job.payload = cad_progress.phase_event(
            job.payload,
            attempt,
            "publish",
            "monolith_pages.json сверен, загрузка масок и сохранение листов",
            cad_progress.now(),
        )
        await session.commit()
        artifacts = await _upload(storage, job, revision.id, attempt, out_dir, files)
        if not await _still_owned(session, job, owner, attempt, lock=True):
            await _discard(storage, artifacts)
            log.warning("cad_lease_lost_before_publish", job_id=str(job.id))
            return job
        try:
            published_pages, polygons_sha256 = await cad_monolith.publish_pages(
                session,
                storage,
                workspace_id=workspace_id,
                project_id=project_id,
                revision_id=revision.id,
                job_id=job.id,
                attempt=attempt,
                document=document,
                extra_qa_notes=extra_qa_notes,
                force_needs_review=force_needs_review,
            )
        except DomainError as error:
            await _discard(storage, artifacts)
            raise CadError(error.code, error.detail) from error
        except StorageUnavailableError as error:
            await _discard(storage, artifacts)
            raise CadError(ErrorCode.STORAGE_UNAVAILABLE, "хранилище недоступно") from error
    except StorageUnavailableError:
        if artifacts:
            await _discard(storage, artifacts)
        if not await _still_owned(session, job, owner, attempt, lock=True):
            return job
        return await _fail(
            session, job, CadError(ErrorCode.STORAGE_UNAVAILABLE, "хранилище недоступно")
        )
    except CadError as failure:
        if not await _still_owned(session, job, owner, attempt, lock=True):
            return job
        return await _fail(session, job, failure)
    finally:
        if attempt_dir is not None:
            shutil.rmtree(attempt_dir, ignore_errors=True)

    elements_count = sum(len(page.elements) for page in document.pages)
    result = {
        "result_status": cad_monolith.RESULT_READY,
        "attempt": attempt,
        "generator_version": job.payload.get("generator_version"),
        "params_sha256": job.payload.get("params_sha256"),
        "input_sha256": revision.source_sha256,
        "monolith_pages_sha256": files[0]["sha256"],
        "page_indexes": pages,
        "counts": {
            "pages": published_pages,
            "with_masks": len(polygons_sha256),
            "elements": elements_count,
        },
        "polygons_sha256": {str(k): v for k, v in polygons_sha256.items()},
        "artifacts": artifacts,
    }
    log.info(
        "cad_monolith_finished",
        job_id=str(job.id),
        pages=published_pages,
        with_masks=len(polygons_sha256),
        elements=elements_count,
    )
    job.payload = cad_progress.finish_attempt(
        job.payload,
        attempt,
        cad_progress.now(),
        outcome="succeeded",
        result_status=cad_monolith.RESULT_READY,
    )
    return await jobs_service.succeed(session, job=job, payload={"cad_result": result})
