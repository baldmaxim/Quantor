"""Поиск артефактов задания в выгрузке: <artifacts_dir>/<job_id>/attempt-N/views/pNNN_vMM/<имя>."""

import re
from pathlib import Path

from .jsonx import JsonObject, arr, load_json, num, obj, text
from .models import ScaleInfo

_ATTEMPT = re.compile(r"^attempt-(\d+)$")


def _attempt_no(path: Path) -> int | None:
    match = _ATTEMPT.match(path.name)
    return int(match.group(1)) if match and path.is_dir() else None


def find_artifact(
    artifacts_dir: Path, job_id: str, name: str, page_index: int | None = None
) -> Path | None:
    """Файл из последней попытки; при нескольких видах — вид нужной страницы, затем по имени."""
    job_dir = artifacts_dir / job_id
    if not job_dir.is_dir():
        return None
    numbered = [(n, d) for d in job_dir.iterdir() if (n := _attempt_no(d)) is not None]
    prefix = f"p{page_index + 1:03d}_" if page_index is not None else None
    for _, attempt in sorted(numbered, key=lambda t: t[0], reverse=True):
        found = sorted(
            (attempt / "views").glob(f"*/{name}"),
            key=lambda p: (prefix is None or not p.parent.name.startswith(prefix), p.parent.name),
        )
        if found:
            return found[0]
    return None


def load_scale(
    scale_path: Path | None, root_payload: JsonObject, final_walls_payload: JsonObject | None
) -> ScaleInfo | None:
    """Масштаб листа: использованное значение и его источник — отдельно от подобранного по размерам.

    Значение — scale_used_for_geometry (иначе mm_per_pdf_point_fitted) из scale.json корневого
    convert; источник — поле source (например operator_calibration), иначе по params.scales.
    """
    scale = obj(load_json(scale_path)) if scale_path is not None else {}
    scales = obj(obj(root_payload.get("params")).get("scales"))
    declared = obj(next(iter(scales.values()), None)) if scales else {}
    fitted = num(scale.get("mm_per_pdf_point_fitted"))
    used = num(scale.get("scale_used_for_geometry"))
    if used is None:
        used = fitted if fitted is not None else num(declared.get("mm_per_pt"))
    if not scale and used is None:
        return None
    source = text(scale.get("source"))
    if source is None:
        source = (
            "operator_calibration"
            if declared.get("calibration_id")
            else ("auto" if declared.get("auto") else None)
        )
    frame = arr(final_walls_payload.get("view_frame")) if final_walls_payload else []
    return ScaleInfo(
        mm_per_pt=None if used is None else round(used, 6),
        source=source,
        status=text(scale.get("dimension_status")) or text(scale.get("status")),
        fitted_mm_per_pt=None if fitted is None else round(fitted, 6),
        final_view_frame_mm_per_pt=(num(frame[2]) if len(frame) == 3 else None),
    )
