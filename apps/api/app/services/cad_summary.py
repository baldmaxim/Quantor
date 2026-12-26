"""Сводка распознавания CAD по проекту: листы последних открываемых ревизий по состоянию.

Источник истины - общий вид конвейера (`cad_pipeline.build_pipelines`): те же листы, что видит
страница ревизии, и то же их состояние (`CadPipelineSheetRead.state`, правило - в
`cad_sheet_state`), одним набором запросов на весь проект. Со строкой маски КР состояние CAD сводит
`cad_sheet_state.merged_state`.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from typing import Final

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from app.contracts.cad_summary import CadDocumentSummaryRead, CadProjectSummaryRead
from app.domain import DocumentKind, GeometryStatus, JobStatus, JobType
from app.models import Document, DocumentRevision, Job, Sheet
from app.models.cad_monolith import CadMonolithSheet
from app.services import cad_monolith, cad_pipeline
from app.services.cad_sheet_state import SheetState, merged_state
from app.services.document_sections import effective_include_in_calc

_NOT_READY: Final = (GeometryStatus.PENDING, GeometryStatus.EXTRACTING, GeometryStatus.FAILED)


async def _latest_openable_by_document(
    session: AsyncSession, *, project_id: uuid.UUID
) -> dict[uuid.UUID, uuid.UUID]:
    """Последняя открываемая ревизия каждого PDF-документа проекта (как в веб-клиенте).

    Открываемая: геометрия не готовится и не отказала, листы есть.
    """
    has_sheets = (
        select(func.count(Sheet.id))
        .where(Sheet.revision_id == DocumentRevision.id)
        .correlate(DocumentRevision)
        .scalar_subquery()
        > 0
    )
    rows = await session.execute(
        select(
            DocumentRevision.document_id,
            DocumentRevision.id,
            Document.display_name,
            Document.document_kind,
            Document.include_in_calc_override,
        )
        .join(Document, Document.id == DocumentRevision.document_id)
        .where(
            Document.project_id == project_id,
            Document.document_kind == DocumentKind.PDF,
            Document.include_in_calc_override.is_not(False),
            DocumentRevision.geometry_status.not_in(_NOT_READY),
            has_sheets,
        )
        .order_by(DocumentRevision.created_at.asc(), DocumentRevision.id.asc())
    )
    # Порядок возрастающий: последняя запись документа перезаписывает предыдущие.
    latest: dict[uuid.UUID, uuid.UUID] = {}
    for document_id, revision_id, display_name, document_kind, override in rows.tuples().all():
        if effective_include_in_calc(display_name, document_kind, override):
            latest[document_id] = revision_id
    return latest


async def latest_openable_revisions(
    session: AsyncSession, *, project_id: uuid.UUID
) -> list[uuid.UUID]:
    """Список id последних открываемых ревизий PDF-документов расчёта."""
    return list((await _latest_openable_by_document(session, project_id=project_id)).values())


async def _monolith_rows(
    session: AsyncSession,
    *,
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_ids: Sequence[uuid.UUID],
) -> dict[uuid.UUID, list[CadMonolithSheet]]:
    """Строки КР по ревизиям: только поля правила `has_masks`, контуры лежат в хранилище."""
    by_revision: dict[uuid.UUID, list[CadMonolithSheet]] = {}
    if not revision_ids:
        return by_revision
    rows = await session.scalars(
        select(CadMonolithSheet)
        .where(
            CadMonolithSheet.workspace_id == workspace_id,
            CadMonolithSheet.project_id == project_id,
            CadMonolithSheet.revision_id.in_(revision_ids),
        )
        .options(
            load_only(
                CadMonolithSheet.revision_id,
                CadMonolithSheet.page_index,
                CadMonolithSheet.mask_status,
                CadMonolithSheet.polygons_storage_key,
                CadMonolithSheet.counts,
                CadMonolithSheet.areas_m2,
            )
        )
    )
    for row in rows:
        by_revision.setdefault(row.revision_id, []).append(row)
    return by_revision


async def _running_volumes(
    session: AsyncSession,
    *,
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_ids: Sequence[uuid.UUID],
) -> set[str]:
    """Ревизии, у которых задание тома КР в очереди или идёт."""
    if not revision_ids:
        return set()
    revision = Job.payload["revision_id"].astext
    return set(
        await session.scalars(
            select(revision).where(
                Job.job_type == JobType.CAD_MONOLITH,
                Job.workspace_id == workspace_id,
                Job.project_id == project_id,
                Job.status.in_([JobStatus.QUEUED, JobStatus.RUNNING]),
                revision.in_([str(item) for item in revision_ids]),
            )
        )
    )


async def build_summary(
    session: AsyncSession, *, workspace_id: uuid.UUID, project_id: uuid.UUID
) -> CadProjectSummaryRead:
    by_document = await _latest_openable_by_document(session, project_id=project_id)
    revision_ids = list(by_document.values())
    pipelines = await cad_pipeline.build_pipelines(
        session, workspace_id=workspace_id, project_id=project_id, revision_ids=revision_ids
    )
    monolith_by_rev = await _monolith_rows(
        session, workspace_id=workspace_id, project_id=project_id, revision_ids=revision_ids
    )
    running_volumes = await _running_volumes(
        session,
        workspace_id=workspace_id,
        project_id=project_id,
        revision_ids=list(monolith_by_rev),
    )

    counts: dict[SheetState, int] = {"done": 0, "review": 0, "running": 0, "failed": 0, "idle": 0}
    documents: list[CadDocumentSummaryRead] = []
    for doc_id, rev_id in by_document.items():
        pipeline = pipelines.get(rev_id)
        page_states: dict[int, SheetState] = (
            {sheet.page_index: sheet.state for sheet in pipeline.sheets}
            if pipeline is not None
            else {}
        )
        volume_running = str(rev_id) in running_volumes
        for row in monolith_by_rev.get(rev_id, ()):
            page_index = row.page_index - 1  # КР нумерует страницы с 1, CAD - с 0
            page_states[page_index] = merged_state(
                cad=page_states.get(page_index),
                mask_status=row.mask_status,
                has_masks=cad_monolith._row_has_masks(row),
                volume_running=volume_running,
            )

        doc_counts: dict[SheetState, int] = {
            "done": 0,
            "review": 0,
            "running": 0,
            "failed": 0,
            "idle": 0,
        }
        for state in page_states.values():
            doc_counts[state] += 1
            counts[state] += 1

        documents.append(
            CadDocumentSummaryRead(
                document_id=doc_id,
                sheets_total=sum(doc_counts.values()),
                sheets_done=doc_counts["done"],
                sheets_review=doc_counts["review"],
                sheets_running=doc_counts["running"],
                sheets_failed=doc_counts["failed"],
                sheets_idle=doc_counts["idle"],
            )
        )

    return CadProjectSummaryRead(
        sheets_total=sum(counts.values()),
        sheets_done=counts["done"],
        sheets_review=counts["review"],
        sheets_running=counts["running"],
        sheets_failed=counts["failed"],
        sheets_idle=counts["idle"],
        documents_total=len(revision_ids),
        documents=documents,
    )
