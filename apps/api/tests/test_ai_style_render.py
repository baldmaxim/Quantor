"""Проверка рендера в отдельном окружении CAD, где установлен PyMuPDF."""

import json
import runpy
from pathlib import Path

import pytest

STYLE_CLI = Path(__file__).resolve().parents[1] / "app" / "cad_worker" / "ai_style_cli.py"


@pytest.mark.parametrize("has_text", [True, False])
def test_style_package_covers_legend_outside_the_view_on_a_rotated_sheet(
    tmp_path: Path, has_text: bool
) -> None:
    pymupdf = pytest.importorskip("pymupdf")
    with pymupdf.open() as document:
        page = document.new_page(width=400, height=800)
        page.set_rotation(90)
        legend = pymupdf.Rect(680, 40, 750, 100) * page.derotation_matrix
        page.draw_rect(legend, color=None, fill=(0, 0, 0))
        if has_text:
            font = pymupdf.Font("cjk")
            page.insert_font(fontname="legend", fontbuffer=font.buffer)
            point = pymupdf.Point(590, 40) * page.derotation_matrix
            page.insert_text(point, "Условные обозначения", fontname="legend", rotate=90)
        document.save(tmp_path / "input.pdf")
    (tmp_path / "manifest.json").write_text(
        json.dumps({"pdf_page": 1, "view_zone": [0, 0, 360, 400]}), encoding="utf-8"
    )

    cli = runpy.run_path(str(STYLE_CLI))
    cli["render"](tmp_path)

    plan = pymupdf.Pixmap(tmp_path / "plan.png")
    assert plan.pixel(plan.width // 2, plan.height // 2) == (255, 255, 255)
    info = json.loads((tmp_path / "render.json").read_bytes())
    assert set(info["sheet_tiles"]) == {name for name, _ in cli["SHEET_TILES"]}
    name = "sheet-top-right.png"
    left, top, right, _ = info["sheet_tiles"][name]
    detail = pymupdf.Pixmap(tmp_path / name)
    zoom = detail.width / (right - left)
    assert detail.pixel(round((715 - left) * zoom), round((70 - top) * zoom)) == (0, 0, 0)
    assert info["legend_tiles"] == ([name] if has_text else [])
