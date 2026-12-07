"""Контракты полистового статуса конструктива КР, масок и заданий монолита."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

MONOLITH_PAGES_SCHEMA = "cad_monolith.pages.v1"
MAX_REQUEST_PAGES = 1000

class MonolithSheetMeta(BaseModel):
    """Метаданные листа из `monolith_pages.json`."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    kind: str | None = None
    mode: str | None = None
    title: str | None = None
    title_elevations: list[object] = Field(default_factory=list)


class MonolithAxesCoordBase(BaseModel):
    """Координатная база осей с ключами корпусов/секций."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    buildings: dict[str, object] = Field(default_factory=dict)


class MonolithAxesMeta(BaseModel):
    """Раздел `axes` страницы из `monolith_pages.json`."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    coord_base: MonolithAxesCoordBase | None = None


class MonolithElementFile(BaseModel):
    """Элемент конструктива страницы из `monolith_pages.json`."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False, populate_by_name=True)

    id: str
    element_class: str = Field(alias="class")
    area_m2: float | None = None
    polygons_pt: list[list[list[list[float]]]] = Field(default_factory=list)
    details: dict[str, object] = Field(default_factory=dict)


class MonolithTotalFile(BaseModel):
    """Агрегированные счётчики по классу элементов на странице."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    n: int = Field(default=0, ge=0)
    area_m2: float | None = None


class MonolithDiagnosticsFile(BaseModel):
    """Диагностика геометрии страницы из `monolith_pages.json`."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    page_size_pt: list[float] = Field(default_factory=list)
    rotation: int = 0
    window_pt: list[float] | None = None


class MonolithPageFile(BaseModel):
    """Одна запись `pages[]` файла `monolith_pages.json`."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    page: Annotated[int, Field(ge=1)]
    status: str
    sheet: MonolithSheetMeta
    axes: MonolithAxesMeta | None = None
    elements: list[MonolithElementFile] = Field(default_factory=list)
    totals: dict[str, MonolithTotalFile] = Field(default_factory=dict)
    diagnostics: MonolithDiagnosticsFile = Field(default_factory=MonolithDiagnosticsFile)


class MonolithPagesFile(BaseModel):
    """Выходной файл `monolith_pages.json`; поле `schema` проверяется до разбора модели."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    generator_version: str
    pages: list[MonolithPageFile] = Field(default_factory=list)


class CadMonolithJobCreate(BaseModel):
    """Постановка задания `cad_monolith`: подмножество страниц (1-based) и принудительный запуск."""

    model_config = ConfigDict(extra="forbid")

    page_indexes: list[Annotated[int, Field(ge=1)]] | None = Field(
        default=None, min_length=1, max_length=MAX_REQUEST_PAGES
    )
    force: bool = False


class CadMonolithJobRead(BaseModel):
    """Состояние задания `cad_monolith`."""

    job_id: UUID
    revision_id: UUID
    status: str
    attempt: int
    error_code: str | None
    error_message: str | None
    page_indexes: list[int] | None
    created_at: datetime
    finished_at: datetime | None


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
    latest_job: CadMonolithJobRead | None = None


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
