"""Сервис полистового статуса конструктива КР и чтения масок монолита из хранилища."""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.contracts.cad_monolith import (
    CadMonolithMaskElementRead,
    CadMonolithRevisionRead,
    CadMonolithSheetMasksRead,
    CadMonolithSheetRead,
    CadMonolithSheetUpdate,
)
from app.errors import DomainError, ErrorCode, not_found
from app.models.cad_monolith import CadMonolithSheet
from app.services import cad as cad_service
from app.storage.base import ObjectNotFoundError, ObjectStorage


class _StoredMasksPayload(BaseModel):
    """Схема JSON-объекта масок листа, хранимого в MinIO/S3 (ADR-0002)."""

    page_size_pt: list[float]
    rotation: int = 0
    window_pt: list[float] | None = None
    elements: list[CadMonolithMaskElementRead] = Field(default_factory=list)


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
    """Вернуть сводку и список листов монолита ревизии, упорядоченный по `page_index`."""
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
