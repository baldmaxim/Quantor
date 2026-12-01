"""Метрики одного walls.json (схема quantor.cad_walls.v1, единицы — мм).

Классы: masonry (кладка), monolith (все monolith_*), partition (frame_partitions),
glazing (остекление), insulation (утеплитель). Длина — length_axis_mm (у остекления —
length_mm), как в p8-models-2026-11-30/bin/analyze.py. Итоги `totals` не используются:
они расходятся с конструкциями на миллиметры. «Без номинала» — thickness_nominal_mm пуст.
door_without_gap — число предупреждений checks.warnings с таким кодом (одно на дверь).
"""

from collections import Counter
from collections.abc import Iterator

from .jsonx import JsonObject, arr, num, obj, text
from .models import DoorStats, RejectStat, Stat, WallsMetrics

NONE_NOMINAL = "none"
CLASS_ORDER = ("masonry", "monolith", "partition", "glazing", "insulation")
_LISTS = (("frame_partitions", "partition"), ("glazing", "glazing"), ("insulation", "insulation"))


def class_of_kind(kind: str) -> str:
    return "monolith" if kind.startswith("monolith") else kind


def nominal_key(item: JsonObject) -> str:
    value = num(item.get("thickness_nominal_mm"))
    return NONE_NOMINAL if value is None else f"{value:g}"


def length_mm(item: JsonObject) -> float:
    value = num(item.get("length_axis_mm"))
    if value is None:
        value = num(item.get("length_mm"))
    return value or 0.0


def check_units(walls: JsonObject) -> None:
    if walls.get("units") != "mm":
        raise ValueError(f"walls.json: ожидались единицы mm, получено {walls.get('units')!r}")


def iter_items(walls: JsonObject) -> Iterator[tuple[str, str, JsonObject]]:
    """(класс, вид, элемент) по конструкциям, перегородкам, остеклению и утеплителю."""
    for raw in arr(walls.get("constructions")):
        item = obj(raw)
        kind = text(item.get("kind")) or "unknown"
        yield class_of_kind(kind), kind, item
    for key, cls in _LISTS:
        for raw in arr(walls.get(key)):
            yield cls, cls, obj(raw)


class _Acc:
    def __init__(self) -> None:
        self.count = 0
        self.length_mm = 0.0
        self.area_mm2 = 0.0

    def add(self, item: JsonObject) -> None:
        self.count += 1
        self.length_mm += length_mm(item)
        self.area_mm2 += num(item.get("area_plan_mm2")) or 0.0

    def stat(self) -> Stat:
        return Stat(self.count, round(self.length_mm / 1000, 3), round(self.area_mm2 / 1e6, 3))


def _nominal_order(key: str) -> tuple[int, float]:
    return (1, 0.0) if key == NONE_NOMINAL else (0, float(key))


def compute_metrics(walls: JsonObject) -> WallsMetrics:
    check_units(walls)
    classes: dict[str, _Acc] = {}
    kinds: dict[str, _Acc] = {}
    nominals: dict[str, dict[str, _Acc]] = {}
    for cls, kind, item in iter_items(walls):
        classes.setdefault(cls, _Acc()).add(item)
        kinds.setdefault(kind, _Acc()).add(item)
        nominals.setdefault(cls, {}).setdefault(nominal_key(item), _Acc()).add(item)
    ordered = [c for c in CLASS_ORDER if c in classes] + sorted(set(classes) - set(CLASS_ORDER))

    rejected = [obj(r) for r in arr(walls.get("ai_rejected"))]
    by_reason: dict[str, list[float]] = {}
    for r in rejected:
        by_reason.setdefault(text(r.get("reason")) or "unknown", []).append(length_mm(r))

    openings = [obj(o) for o in arr(walls.get("openings"))]
    doors = [o for o in openings if o.get("kind") == "door"]
    warnings = Counter(
        text(obj(w).get("code")) or "unknown" for w in arr(obj(walls.get("checks")).get("warnings"))
    )
    slab_mm2 = num(obj(walls.get("slab")).get("area_mm2"))
    no_nominal = nominals.get("masonry", {}).get(NONE_NOMINAL, _Acc())
    return WallsMetrics(
        generator=text(walls.get("generator")),
        classes={c: classes[c].stat() for c in ordered},
        kinds={k: kinds[k].stat() for k in sorted(kinds)},
        nominals={
            c: {n: nominals[c][n].stat() for n in sorted(nominals[c], key=_nominal_order)}
            for c in ordered
        },
        masonry_no_nominal=no_nominal.stat(),
        ai_rejected=RejectStat(len(rejected), round(sum(length_mm(r) for r in rejected) / 1000, 3)),
        ai_rejected_by_reason={
            k: RejectStat(len(v), round(sum(v) / 1000, 3)) for k, v in sorted(by_reason.items())
        },
        doors=DoorStats(
            count=len(doors),
            by_status=dict(
                sorted(Counter(text(d.get("status")) or "unknown" for d in doors).items())
            ),
            door_without_gap=warnings.get("door_without_gap", 0),
        ),
        openings_by_kind=dict(
            sorted(Counter(text(o.get("kind")) or "unknown" for o in openings).items())
        ),
        warnings=dict(sorted(warnings.items())),
        slab_area_m2=None if slab_mm2 is None else round(slab_mm2 / 1e6, 3),
        slab_holes=len(arr(walls.get("slab_holes"))),
    )
