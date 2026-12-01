"""Сравнение предсказанного walls.json с эталоном того же формата.

Длины — по классам и номиналам (ошибка абсолютная и относительная к эталону), IoU площади
по классу на сетке `grid_mm` (по умолчанию 20 мм, координаты walls.json — мм), двери —
полнота и точность при сопоставлении центров «один к одному» (жадно по возрастанию
расстояния, допуск `door_tol_mm`, по умолчанию 300 мм).
"""

import math

from .jsonx import JsonObject, arr, num, obj
from .models import Comparison, DoorMatch, IouResult, Stat, ValueDiff, WallsMetrics
from .raster import cells, intersection_cells, parse_polygon, rasterize
from .walls_metrics import CLASS_ORDER, NONE_NOMINAL, check_units, compute_metrics, iter_items

DEFAULT_GRID_MM = 20.0
DEFAULT_DOOR_TOL_MM = 300.0
_ZERO = Stat(0, 0.0, 0.0)


def value_diff(pred: float, ref: float) -> ValueDiff:
    abs_err = abs(pred - ref)
    rel_err = (0.0 if abs_err == 0 else None) if ref == 0 else abs_err / abs(ref)
    return ValueDiff(
        pred=round(pred, 3),
        ref=round(ref, 3),
        delta=round(pred - ref, 3),
        abs_err=round(abs_err, 3),
        rel_err=None if rel_err is None else round(rel_err, 5),
    )


def _union_order(a: list[str], b: list[str]) -> list[str]:
    keys = set(a) | set(b)
    return [c for c in CLASS_ORDER if c in keys] + sorted(keys - set(CLASS_ORDER))


def _nominal_order(key: str) -> tuple[int, float]:
    return (1, 0.0) if key == NONE_NOMINAL else (0, float(key))


def door_centers(walls: JsonObject) -> list[tuple[float, float]]:
    centers: list[tuple[float, float]] = []
    for raw in arr(walls.get("openings")):
        opening = obj(raw)
        if opening.get("kind") != "door":
            continue
        xy = arr(opening.get("center"))
        x, y = (num(xy[0]), num(xy[1])) if len(xy) >= 2 else (None, None)
        if x is not None and y is not None:
            centers.append((x, y))
    return centers


def match_doors(pred: JsonObject, ref: JsonObject, tolerance_mm: float) -> DoorMatch:
    p_centers, r_centers = door_centers(pred), door_centers(ref)
    pairs = sorted(
        (math.dist(p, r), i, j)
        for i, p in enumerate(p_centers)
        for j, r in enumerate(r_centers)
        if math.dist(p, r) <= tolerance_mm
    )
    used_p: set[int] = set()
    used_r: set[int] = set()
    for _, i, j in pairs:
        if i not in used_p and j not in used_r:
            used_p.add(i)
            used_r.add(j)
    matched = len(used_p)
    return DoorMatch(
        ref_count=len(r_centers),
        pred_count=len(p_centers),
        matched=matched,
        recall=round(matched / len(r_centers), 5) if r_centers else None,
        precision=round(matched / len(p_centers), 5) if p_centers else None,
        tolerance_mm=tolerance_mm,
    )


def _iou_for_class(pred: JsonObject, ref: JsonObject, cls: str, step_mm: float) -> IouResult:
    sides = []
    for walls in (pred, ref):
        polygons = [parse_polygon(item) for c, _, item in iter_items(walls) if c == cls]
        sides.append(rasterize([p for p in polygons if p], step_mm))
    pred_rows, ref_rows = sides
    inter = intersection_cells(pred_rows, ref_rows)
    n_pred, n_ref = cells(pred_rows), cells(ref_rows)
    union = n_pred + n_ref - inter
    cell_m2 = (step_mm / 1000) ** 2
    return IouResult(
        iou=round(inter / union, 5) if union else None,
        pred_area_m2=round(n_pred * cell_m2, 3),
        ref_area_m2=round(n_ref * cell_m2, 3),
        inter_area_m2=round(inter * cell_m2, 3),
        union_area_m2=round(union * cell_m2, 3),
    )


def compare_metrics(
    pred: WallsMetrics, ref: WallsMetrics
) -> tuple[dict[str, ValueDiff], dict[str, dict[str, ValueDiff]], ValueDiff, ValueDiff | None]:
    by_class = {
        c: value_diff(pred.classes.get(c, _ZERO).length_m, ref.classes.get(c, _ZERO).length_m)
        for c in _union_order(list(pred.classes), list(ref.classes))
    }
    by_nominal: dict[str, dict[str, ValueDiff]] = {}
    for c in by_class:
        p_nom, r_nom = pred.nominals.get(c, {}), ref.nominals.get(c, {})
        keys = sorted(set(p_nom) | set(r_nom), key=_nominal_order)
        by_nominal[c] = {
            k: value_diff(p_nom.get(k, _ZERO).length_m, r_nom.get(k, _ZERO).length_m) for k in keys
        }
    no_nominal = value_diff(pred.masonry_no_nominal.length_m, ref.masonry_no_nominal.length_m)
    slab = (
        value_diff(pred.slab_area_m2, ref.slab_area_m2)
        if pred.slab_area_m2 is not None and ref.slab_area_m2 is not None
        else None
    )
    return by_class, by_nominal, no_nominal, slab


def compare_walls(
    pred: JsonObject,
    ref: JsonObject,
    grid_mm: float = DEFAULT_GRID_MM,
    door_tol_mm: float = DEFAULT_DOOR_TOL_MM,
) -> Comparison:
    check_units(pred)
    check_units(ref)
    by_class, by_nominal, no_nominal, slab = compare_metrics(
        compute_metrics(pred), compute_metrics(ref)
    )
    classes = list(by_class)
    return Comparison(
        grid_mm=grid_mm,
        lengths_by_class=by_class,
        lengths_by_nominal=by_nominal,
        masonry_no_nominal=no_nominal,
        iou_by_class={c: _iou_for_class(pred, ref, c, grid_mm) for c in classes},
        doors=match_doors(pred, ref, door_tol_mm),
        slab_area_m2=slab,
    )
