"""Результаты бенчмарка — иммутабельные dataclass, сериализуются в metrics.json."""

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Stat:
    """Число конструкций, длина оси (м) и площадь в плане (м²)."""

    count: int
    length_m: float
    area_m2: float


@dataclass(frozen=True)
class RejectStat:
    count: int
    length_m: float


@dataclass(frozen=True)
class DoorStats:
    count: int
    by_status: dict[str, int]
    door_without_gap: int


@dataclass(frozen=True)
class WallsMetrics:
    generator: str | None
    classes: dict[str, Stat]
    kinds: dict[str, Stat]
    nominals: dict[str, dict[str, Stat]]
    masonry_no_nominal: Stat
    ai_rejected: RejectStat
    ai_rejected_by_reason: dict[str, RejectStat]
    doors: DoorStats
    openings_by_kind: dict[str, int]
    warnings: dict[str, int]
    slab_area_m2: float | None
    slab_holes: int


@dataclass(frozen=True)
class ValueDiff:
    pred: float
    ref: float
    delta: float
    abs_err: float
    rel_err: float | None


@dataclass(frozen=True)
class IouResult:
    iou: float | None
    pred_area_m2: float
    ref_area_m2: float
    inter_area_m2: float
    union_area_m2: float


@dataclass(frozen=True)
class DoorMatch:
    ref_count: int
    pred_count: int
    matched: int
    recall: float | None
    precision: float | None
    tolerance_mm: float


@dataclass(frozen=True)
class Comparison:
    grid_mm: float
    lengths_by_class: dict[str, ValueDiff]
    lengths_by_nominal: dict[str, dict[str, ValueDiff]]
    masonry_no_nominal: ValueDiff
    iou_by_class: dict[str, IouResult]
    doors: DoorMatch
    slab_area_m2: ValueDiff | None


@dataclass(frozen=True)
class ScaleInfo:
    mm_per_pt: float | None
    source: str | None
    status: str | None
    fitted_mm_per_pt: float | None
    final_view_frame_mm_per_pt: float | None


@dataclass(frozen=True)
class ChainResult:
    root_job_id: str
    model: str | None
    jobs_by_type: dict[str, int]
    cost_usd: float
    cost_by_role: dict[str, float]
    minutes: float
    corrector_rounds: int
    verifier_runs: int
    stop_reason: str | None
    progress_status: str | None
    final_walls_job_id: str | None
    scale: ScaleInfo | None


@dataclass(frozen=True)
class SheetResult:
    id: str
    chain: ChainResult | None
    metrics: WallsMetrics | None
    comparison: Comparison | None
    notes: list[str] = field(default_factory=list)
