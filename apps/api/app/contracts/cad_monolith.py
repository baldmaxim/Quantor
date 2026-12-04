"""Контракты полистового статуса конструктива КР и масок монолита."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field


class CadMonolithSheetRead(BaseModel):
    """Статус конструктива и маскирования монолита по одному листу ревизии."""

    id: UUID
    revision_id: UUID
    page_index: int
    sheet_kind: str
    extraction_mode: str
    mask_status: str
    building_keys: list[str]
    title: str | None
    elevation_m: float | None
    counts: dict[str, int]
    areas_m2: dict[str, float]
    has_masks: bool
    qa_notes: list[str]
    updated_at: datetime


class CadMonolithRevisionRead(BaseModel):
    """Сводка и список листов монолита КР по ревизии."""

    revision_id: UUID
    total_sheets: int
    ready_count: int
    review_count: int
    approved_count: int
    failed_count: int
    sheets: list[CadMonolithSheetRead]


class CadMonolithMaskElementRead(BaseModel):
    """Один распознанный элемент конструктива с полигонами в координатах страницы (pt)."""

    id: str
    element_class: str
    area_m2: float | None = None
    polygons_pt: list[list[list[list[float]]]]
    details: dict[str, object] = Field(default_factory=dict)


class CadMonolithSheetMasksRead(BaseModel):
    """Полигоны масок монолита КР для одного листа ревизии."""

    revision_id: UUID
    page_index: int
    sheet_kind: str
    mask_status: str
    page_size_pt: list[float]
    rotation: int
    window_pt: list[float] | None
    elements: list[CadMonolithMaskElementRead]


class CadMonolithSheetUpdate(BaseModel):
    """Обновление статуса проверки и замечаний по листу монолита."""

    mask_status: Literal["ready", "needs_review", "approved"]
    qa_notes: list[str] | None = None
