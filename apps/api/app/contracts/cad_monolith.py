"""Контракты полистового статуса конструктива КР, масок и заданий монолита."""

from __future__ import annotations

import math
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MONOLITH_PAGES_SCHEMA = "cad_monolith.pages.v1"
MAX_REQUEST_PAGES = 1000
MAX_HINT_BBOXES = 64


def _validate_bbox_pt_list(boxes: list[list[float]]) -> list[list[float]]:
    if len(boxes) > MAX_HINT_BBOXES:
        raise ValueError(f"не более {MAX_HINT_BBOXES} рамок")
    cleaned: list[list[float]] = []
    for box in boxes:
        if len(box) != 4 or not all(
            isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)
            for value in box
        ):
            raise ValueError("каждая рамка должна содержать 4 конечных числа")
        x0, y0, x1, y1 = (float(value) for value in box)
        if x1 <= x0 or y1 <= y0:
            raise ValueError("координаты рамки должны удовлетворять x1 > x0 и y1 > y0")
        cleaned.append([x0, y0, x1, y1])
    return cleaned


class CadMonolithSheetHints(BaseModel):
    """Подсказки для повторного прогона листа монолита КР (`--hints`)."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    exclude_bboxes_pt: list[list[float]] = Field(default_factory=list, max_length=MAX_HINT_BBOXES)
    missing_wall_bboxes_pt: list[list[float]] = Field(
        default_factory=list, max_length=MAX_HINT_BBOXES
    )
    close_gap_px: int | None = Field(default=None, ge=1, le=15)
    max_cell_m2: float | None = Field(default=None, ge=0.3, le=12.0)

    @field_validator("exclude_bboxes_pt", "missing_wall_bboxes_pt")
    @classmethod
    def _check_bboxes_pt(cls, value: list[list[float]]) -> list[list[float]]:
        return _validate_bbox_pt_list(value)


MonolithAiFindingKind = Literal[
    "missing_wall",
    "missing_column",
    "missing_core",
    "false_element",
    "slab_gap",
]


class MonolithAiFinding(BaseModel):
    """Одно замечание Vision-правщика с нормализованной рамкой на изображении листа."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    kind: MonolithAiFindingKind
    bbox_norm: list[float] = Field(min_length=4, max_length=4)
    note: str = Field(max_length=300)

    @model_validator(mode="before")
    @classmethod
    def _normalize_aliases(cls, data: object) -> object:
        if not isinstance(data, dict):
            return data
        out = dict(data)
        if "kind" not in out and "type" in out:
            out["kind"] = out.pop("type")
        if "note" not in out and "comment" in out:
            raw_note = out.pop("comment")
            out["note"] = raw_note[:300] if isinstance(raw_note, str) else raw_note
        return out

    @field_validator("bbox_norm")
    @classmethod
    def _check_bbox_norm(cls, value: list[float]) -> list[float]:
        if len(value) != 4 or not all(
            isinstance(item, int | float) and not isinstance(item, bool) and math.isfinite(item)
            for item in value
        ):
            raise ValueError("bbox_norm должен содержать 4 конечных числа")
        u0, v0, u1, v1 = (float(item) for item in value)
        if not (0.0 <= u0 < u1 <= 1.0 and 0.0 <= v0 < v1 <= 1.0):
            raise ValueError("bbox_norm: 0 <= u0 < u1 <= 1 и 0 <= v0 < v1 <= 1")
        return [u0, v0, u1, v1]


class MonolithAiReviewReport(BaseModel):
    """Структурированный ответ Vision-правщика по одному листу монолита КР."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    verdict: Literal["clean", "needs_correction"]
    summary: str = Field(max_length=600)
    findings: list[MonolithAiFinding] = Field(default_factory=list, max_length=40)

    @model_validator(mode="before")
    @classmethod
    def _normalize_verdict(cls, data: object) -> object:
        if not isinstance(data, dict):
            return data
        out = dict(data)
        if out.get("verdict") == "defects":
            out["verdict"] = "needs_correction"
        if isinstance(out.get("summary"), str) and len(out["summary"]) > 600:
            out["summary"] = out["summary"][:600]
        return out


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
    hints: CadMonolithSheetHints | None = None
    run_ai_review: bool = False
    max_iterations: int = Field(default=3, ge=1, le=5)

    @model_validator(mode="after")
    def _validate_ai_review_single_page(self) -> CadMonolithJobCreate:
        if self.run_ai_review and (self.page_indexes is None or len(self.page_indexes) != 1):
            raise ValueError("ИИ-доработка запускается строго по одному листу")
        return self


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
