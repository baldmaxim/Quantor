"""Растеризация многоугольников построчно (без numpy) и IoU площадей.

Сетка привязана к нулю координат walls.json (мм): ячейка (i, j) покрыта, если её центр
((i + 0.5) * шаг, (j + 0.5) * шаг) лежит внутри многоугольника (правило чётности: дыры —
кольца holes). Строка хранится как список целочисленных интервалов [a, b) индексов ячеек;
объединение классов — слияние интервалов построчно.
"""

import math

from .jsonx import JsonObject, arr, num, obj

type Point = tuple[float, float]
type Ring = list[Point]
type Rows = dict[int, list[tuple[int, int]]]


def parse_polygon(item: JsonObject) -> list[Ring]:
    """Кольца элемента: shell и holes. Битые точки пропускаются, кольцо < 3 точек отбрасывается."""
    polygon = obj(item.get("polygon"))
    rings: list[Ring] = []
    for raw in [polygon.get("shell"), *arr(polygon.get("holes"))]:
        ring: Ring = []
        for p in arr(raw):
            xy = arr(p)
            x, y = (num(xy[0]), num(xy[1])) if len(xy) >= 2 else (None, None)
            if x is not None and y is not None:
                ring.append((x, y))
        if len(ring) >= 3:
            rings.append(ring)
    return rings


def _add_polygon(rows: Rows, rings: list[Ring], step: float) -> None:
    crossings: dict[int, list[float]] = {}
    for ring in rings:
        for k, (x1, y1) in enumerate(ring):
            x2, y2 = ring[(k + 1) % len(ring)]
            if y1 == y2:
                continue
            y_lo, y_hi = (y1, y2) if y1 < y2 else (y2, y1)
            first = math.ceil(y_lo / step - 0.5)
            last = math.ceil(y_hi / step - 0.5) - 1
            for j in range(first, last + 1):
                y = (j + 0.5) * step
                crossings.setdefault(j, []).append(x1 + (y - y1) * (x2 - x1) / (y2 - y1))
    for j, xs in crossings.items():
        xs.sort()
        for a, b in zip(xs[0::2], xs[1::2], strict=False):
            i0, i1 = math.ceil(a / step - 0.5), math.ceil(b / step - 0.5)
            if i1 > i0:
                rows.setdefault(j, []).append((i0, i1))


def _merge(intervals: list[tuple[int, int]]) -> list[tuple[int, int]]:
    merged: list[tuple[int, int]] = []
    for a, b in sorted(intervals):
        if merged and a <= merged[-1][1]:
            if b > merged[-1][1]:
                merged[-1] = (merged[-1][0], b)
        else:
            merged.append((a, b))
    return merged


def rasterize(polygons: list[list[Ring]], step_mm: float) -> Rows:
    """Объединение многоугольников: построчные слитые интервалы ячеек."""
    rows: Rows = {}
    for rings in polygons:
        _add_polygon(rows, rings, step_mm)
    return {j: _merge(iv) for j, iv in sorted(rows.items())}


def cells(rows: Rows) -> int:
    return sum(b - a for iv in rows.values() for a, b in iv)


def intersection_cells(a: Rows, b: Rows) -> int:
    total = 0
    for j, left in a.items():
        right = b.get(j)
        if not right:
            continue
        p = q = 0
        while p < len(left) and q < len(right):
            lo, hi = max(left[p][0], right[q][0]), min(left[p][1], right[q][1])
            if hi > lo:
                total += hi - lo
            if left[p][1] < right[q][1]:
                p += 1
            else:
                q += 1
    return total


def union_rows(*parts: Rows) -> Rows:
    """Объединение наборов строк: построчное слияние интервалов."""
    rows: Rows = {}
    for part in parts:
        for j, intervals in part.items():
            rows.setdefault(j, []).extend(intervals)
    return {j: _merge(iv) for j, iv in sorted(rows.items())}


def subtract_rows(a: Rows, b: Rows) -> Rows:
    """Строки a без ячеек b (интервалы [a, b) обеих сторон слиты и отсортированы)."""
    result: Rows = {}
    for j, left in a.items():
        cut = b.get(j)
        if not cut:
            result[j] = list(left)
            continue
        kept: list[tuple[int, int]] = []
        for lo, hi in left:
            for c_lo, c_hi in cut:
                if c_hi <= lo:
                    continue
                if c_lo >= hi:
                    break
                if c_lo > lo:
                    kept.append((lo, c_lo))
                lo = max(lo, c_hi)
                if lo >= hi:
                    break
            if lo < hi:
                kept.append((lo, hi))
        if kept:
            result[j] = kept
    return result


def rect_rows(x0: float, y0: float, x1: float, y1: float, step_mm: float) -> Rows:
    """Ячейки прямоугольника [x0, x1] x [y0, y1] (мм); границы в любом порядке."""
    lo_x, hi_x = sorted((x0, x1))
    lo_y, hi_y = sorted((y0, y1))
    ring: Ring = [(lo_x, lo_y), (hi_x, lo_y), (hi_x, hi_y), (lo_x, hi_y)]
    return rasterize([[ring]], step_mm)
