"""Общие помощники тестов: загрузка синтетических фикстур и раскладка артефактов."""

import copy
import json
from pathlib import Path

from benchmark_outline.jsonx import Json, JsonObject, arr, load_json, obj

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
