"""Общие помощники тестов: загрузка синтетических фикстур и раскладка артефактов."""

import copy
import json
from pathlib import Path

from benchmark_outline.jsonx import Json, JsonObject, arr, load_json, obj
from benchmark_outline.raster import rect_rows, union_rows
from benchmark_outline.refraster import SCHEMA, rows_to_json

FIXTURES = Path(__file__).resolve().parent.parent / "fixtures"


def load_ref() -> JsonObject:
    return obj(load_json(FIXTURES / "walls_ref.json"))


def clone(walls: JsonObject) -> JsonObject:
    copied: Json = copy.deepcopy(walls)
    return obj(copied)


def construction(walls: JsonObject, item_id: str) -> JsonObject:
    for raw in arr(walls.get("constructions")):
        item = obj(raw)
        if item.get("id") == item_id:
            return item
    raise KeyError(item_id)


def shift_y(item: JsonObject, dy: float) -> None:
    """Сдвигает кольца многоугольника элемента по y."""
    polygon = obj(item.get("polygon"))
    for ring in [polygon.get("shell"), *arr(polygon.get("holes"))]:
        for point in arr(ring):
            xy = arr(point)
            value = xy[1]
            assert isinstance(value, int | float)
            xy[1] = value + dy


def put_artifact(
    artifacts: Path, job_id: str, name: str, data: JsonObject, attempt: int = 1
) -> None:
    target = artifacts / job_id / f"attempt-{attempt}" / "views" / "p001_v01" / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(data), encoding="utf-8")


def make_artifacts(root: Path) -> Path:
    """walls.json для успешных walls фикстуры (кроме a-walls-noart) и scale.json корня a-root."""
    ref = load_ref()
    for job_id in ("a-walls0", "a-walls1", "a-other-page", "b-walls0"):
        put_artifact(root, job_id, "walls.json", ref)
    scale: JsonObject = {
        "scale_used_for_geometry": 35.0,
        "mm_per_pdf_point_fitted": 35.2,
        "source": "operator_calibration",
        "dimension_status": "dimension_checks_passed",
    }
    put_artifact(root, "a-root", "scale.json", scale)
    return root


type Rect = tuple[float, float, float, float]  # x0, y0, x1, y1, мм
type TypeSpec = tuple[
    str, str, str, float, list[str], list[Rect]
]  # key, label, class, nominal, codes, rects

# Типы синтетического эталона: монолит короче pred (3000 против 4000), три типа 80 мм.
REF_TYPES: list[TypeSpec] = [
    ("monolith", "монолит", "monolith", 200.0, [], [(0, 0, 3000, 200)]),
    ("pskc_190", "ПСКЦ-190", "masonry", 190.0, [], [(0, 1000, 2000, 1200)]),
    ("pgp_80", "ПГП 80", "masonry", 80.0, [], [(0, 2000, 3000, 2080)]),
    ("pgp_80_wet", "ПГП влагостойкие 80", "masonry", 80.0, [], [(0, 3000, 2000, 3080)]),
    ("polygran_80", "Полигран 80ПГ", "masonry", 80.0, [], [(0, 6000, 500, 6080)]),
]


def load_types_walls() -> JsonObject:
    return obj(load_json(FIXTURES / "walls_types.json"))


def ref_door(
    door_id: str,
    width: float,
    centers: list[tuple[float, float]],
    block: tuple[float, float],
    source: str = "wall_mask",
    leaves: int = 1,
) -> JsonObject:
    leaf: JsonObject = {"hinge_mm": [0.0, 0.0], "radius_mm": width}
    return {
        "id": door_id,
        "width_mm": width,
        "centers_mm": [[x, y] for x, y in centers],
        "block_center_mm": [block[0], block[1]],
        "blade_source": source,
        "leaves": [dict(leaf) for _ in range(leaves)],
    }


# Двери эталона к walls_types.json (мм): R1-D1 совпала, R2-D2 (ширина +100), R3-D3 (дверь без
# разрыва, по центру блока), R4 — только в эталоне, R5 — полотно неопределено, подошёл второй центр;
# D4 — только у движка.
REF_DOORS: list[JsonObject] = [
    ref_door("R1", 800, [(1000, 1100)], (1000, 500)),
    ref_door("R2", 800, [(3100, 1100)], (3100, 500)),
    ref_door("R3", 800, [(5100, 1100)], (5100, 2000)),
    ref_door("R4", 800, [(9000, 1100)], (9000, 500)),
    ref_door("R5", 800, [(11000, 700), (11000, 1900)], (11000, 1300), "ambiguous"),
]


def ref_raster_data(
    doors: list[JsonObject] | None = None,
    types: list[TypeSpec] | None = None,
    mm_per_pt: float = 40.0,
    origin_pt: tuple[float, float] = (1.0, 2.0),
    step_mm: float = 20.0,
) -> JsonObject:
    """Содержимое ref_raster.json по прямоугольникам (мм) — как его пишет внешний скрипт."""
    entries: list[Json] = []
    for key, label, cls, nominal, codes, rects in types or REF_TYPES:
        rows = union_rows(*(rect_rows(*r, step_mm) for r in rects))
        entries.append(
            {
                "key": key,
                "label": label,
                "class": cls,
                "nominal_mm": nominal,
                "material_codes": list(codes),
                "rows": rows_to_json(rows),
            }
        )
    return {
        "schema": SCHEMA,
        "source": {"file": "synthetic.pdf", "sha256": "0" * 64, "page": 0},
        "frame": {"mm_per_pt": mm_per_pt, "origin_pdf_display_pt": [origin_pt[0], origin_pt[1]]},
        "step_mm": step_mm,
        "types": entries,
        **({"doors": list(doors)} if doors is not None else {}),
    }


def write_ref_raster(path: Path, data: JsonObject | None = None) -> Path:
    path.write_text(json.dumps(data or ref_raster_data()), encoding="utf-8")
    return path
