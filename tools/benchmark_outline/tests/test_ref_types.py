import copy
import json
from pathlib import Path

import pytest

from benchmark_outline.cli import main
from benchmark_outline.compare import compare_by_type
from benchmark_outline.jsonx import Json, JsonObject, arr, obj
from benchmark_outline.models import RasterComparison, TypeCompare
from benchmark_outline.raster import rasterize, rect_rows, subtract_rows, union_rows
from benchmark_outline.refraster import load_ref_raster, parse_ref_raster, pt_to_mm
from benchmark_outline.runner import load_set

from .bench_support import (
    FIXTURES,
    REF_TYPES,
    TypeSpec,
    load_types_walls,
    make_artifacts,
    put_artifact,
    ref_raster_data,
    write_ref_raster,
)

# Зона исключения: в мм x -100..1400, y 2960..3120 (k = 40, начало (1, 2)) — целиком pred G2
# (x 0..1000, y 3000..3080) и первые 1400 мм эталона «ПГП влагостойкие 80» (x 0..2000).
IGNORE_PT = [[-1.5, -76.0, 36.0, -72.0]]


def _rows(result: RasterComparison) -> dict[str, TypeCompare]:
    return {r.key: r for r in result.rows}


def _compare(
    ignore: list[list[float]] | None = None,
    types: list[TypeSpec] | None = None,
    walls: JsonObject | None = None,
) -> RasterComparison:
    ref = parse_ref_raster(ref_raster_data(types=types))
    return compare_by_type(walls or load_types_walls(), ref, ignore)


def test_loader_roundtrip(tmp_path: Path) -> None:
    ref = load_ref_raster(write_ref_raster(tmp_path / "ref_raster.json"))
    assert ref.step_mm == 20.0
    assert (ref.mm_per_pt, ref.origin_pt) == (40.0, (1.0, 2.0))
    assert [t.key for t in ref.types] == [t[0] for t in REF_TYPES]
    monolith = ref.types[0]
    assert (monolith.cls, monolith.nominal_mm) == ("monolith", 200.0)
    assert monolith.rows == rect_rows(0, 0, 3000, 200, 20.0)
    assert pt_to_mm(ref, 36.0, -72.0) == (1400.0, 2960.0)


@pytest.mark.parametrize(
    "mutate",
    [
        lambda d: d.update(schema="other"),
        lambda d: d.update(step_mm=0),
        lambda d: d.update(types=[]),
        lambda d: d.update(source={"file": "x.pdf"}),
        lambda d: d.update(frame={"mm_per_pt": -1, "origin_pdf_display_pt": [0, 0]}),
        lambda d: d.update(frame={"mm_per_pt": 35, "origin_pdf_display_pt": [0]}),
        lambda d: d.update(types=[*arr(d["types"]), arr(d["types"])[0]]),
        lambda d: obj(arr(d["types"])[0]).update({"class": "slab"}),
        lambda d: obj(arr(d["types"])[0]).update({"nominal_mm": None}),
        lambda d: obj(arr(d["types"])[0]).update({"rows": [1]}),
        lambda d: obj(arr(d["types"])[0]).update({"rows": {"x": [[0, 1]]}}),
        lambda d: obj(arr(d["types"])[0]).update({"rows": {"1": [[3, 3]]}}),
        lambda d: obj(arr(d["types"])[0]).update({"rows": {"1": [[0, 5], [4, 8]]}}),
        lambda d: obj(arr(d["types"])[0]).update({"rows": {"1": [[0, 1.5]]}}),
    ],
)
def test_loader_rejects_bad_data(mutate: object) -> None:
    data = copy.deepcopy(ref_raster_data())
    assert callable(mutate)
    mutate(data)
    with pytest.raises(ValueError, match=r"ref_raster\.json"):
        parse_ref_raster(data)


def test_row_operations() -> None:
    a = {0: [(0, 10), (20, 30)], 1: [(0, 5)]}
    b = {0: [(5, 22)], 2: [(0, 1)]}
    assert subtract_rows(a, b) == {0: [(0, 5), (22, 30)], 1: [(0, 5)]}
    assert union_rows(a, b) == {0: [(0, 30)], 1: [(0, 5)], 2: [(0, 1)]}
    assert rect_rows(40, 20, 0, 0, 20.0) == rasterize(
        [[[(0, 0), (40, 0), (40, 20), (0, 20)]]], 20.0
    )
    assert subtract_rows({0: [(0, 10)]}, {0: [(0, 10)]}) == {}


def test_by_type_metrics() -> None:
    rows = _compare().rows
    by_key = {r.key: r for r in rows}
    assert [r.key for r in rows] == [
        "monolith",
        "pskc_190",
        "pgp_80",
        "pgp_80_wet",
        "polygran_80",
        "masonry_80",
        "undistinguished_masonry_80",
        "outside_legend",
    ]
    mono = by_key["monolith"]  # pred 4000 мм против эталона 3000 мм по 200 мм
    assert (mono.pred_area_m2, mono.ref_area_m2, mono.inter_area_m2) == (0.8, 0.6, 0.6)
    assert (mono.iou, mono.precision, mono.recall) == (0.75, 0.75, 1.0)
    assert (mono.pred_m, mono.ref_m) == (4.0, 3.0)
    pskc = by_key["pskc_190"]
    assert pskc.iou == 1.0
    assert (pskc.pred_m, pskc.ref_m) == (2.105, 2.105)  # 0.4 м² / 0.19 м


def test_undistinguished_types_use_group_coverage() -> None:
    by_key = _rows(_compare())
    for key, coverage, ref_m in (
        ("pgp_80", 1.0, 3.0),
        ("pgp_80_wet", 0.5, 2.0),  # pred G2 покрывает 1000 мм из 2000 мм
        ("polygran_80", 0.0, 0.5),
    ):
        row = by_key[key]
        assert not row.distinguished
        assert (row.iou, row.precision, row.recall, row.pred_area_m2, row.pred_m) == (None,) * 5
        assert (row.coverage, row.ref_m) == (coverage, ref_m)


def test_group_80_and_undistinguished_row() -> None:
    result = _compare()
    by_key = _rows(result)
    group = by_key["masonry_80"]
    assert group.label.startswith("вся кладка 80 мм")
    assert (group.pred_area_m2, group.ref_area_m2, group.inter_area_m2) == (0.32, 0.44, 0.32)
    assert group.iou == pytest.approx(0.32 / 0.44, abs=1e-5)
    assert (group.precision, group.recall) == (1.0, group.iou)
    assert (group.pred_m, group.ref_m) == (4.0, 5.5)
    und = by_key["undistinguished_masonry_80"]
    assert und.kind == "undistinguished"
    assert (und.pred_area_m2, und.pred_m, und.ref_area_m2, und.iou) == (0.32, 4.0, None, None)
    assert len(result.notes) == 1
    assert "gypsum_tongue_groove" in result.notes[0] and "80 мм" in result.notes[0]


def test_outside_legend_row_and_skipped_lists() -> None:
    result = _compare()
    outside = _rows(result)["outside_legend"]  # кладка 120 мм и без номинала; ai_rejected нет
    assert (outside.kind, outside.pred_area_m2, outside.pred_m) == ("outside", 0.1, None)
    # утеплитель и отклонённое не попадают ни в один тип
    assert sum(r.pred_area_m2 or 0 for r in result.rows if r.kind == "type") == pytest.approx(
        0.8 + 0.4
    )


def test_ignore_regions_cut_pred_and_ref() -> None:
    result = _compare(IGNORE_PT)
    by_key = _rows(result)
    assert result.ignored_area_m2 == pytest.approx(75 * 8 * 0.0004)
    assert result.ignore_regions_pt == IGNORE_PT
    group = by_key["masonry_80"]
    # pred: только G1 (G2 целиком вырезан); эталон: ПГП 80 + хвост влагостойких 600 мм + полигран
    assert (group.pred_area_m2, group.ref_area_m2) == (0.24, 0.328)
    assert group.precision == 1.0
    assert group.recall == pytest.approx(0.24 / 0.328, abs=1e-5)
    assert by_key["pgp_80_wet"].ref_area_m2 == 0.048
    assert by_key["monolith"].iou == 0.75  # вне зоны
    assert _compare().ignored_area_m2 == 0.0


def test_material_codes_make_types_distinguished() -> None:
    types = [
        (k, label, cls, nominal, [f"code_{k}"] if nominal == 80.0 else codes, rects)
        for k, label, cls, nominal, codes, rects in REF_TYPES
    ]
    walls = load_types_walls()
    hints = {"G1": "code_pgp_80", "G2": "code_pgp_80_wet"}
    for raw in arr(walls["constructions"]):
        item = obj(raw)
        if item["id"] in hints:
            obj(item["material_hint"])["value"] = hints[str(item["id"])]
    result = _compare(types=types, walls=walls)
    by_key = _rows(result)
    assert "undistinguished_masonry_80" not in by_key and result.notes == []
    assert all(by_key[k].distinguished for k in ("pgp_80", "pgp_80_wet", "polygran_80"))
    assert by_key["pgp_80"].iou == 1.0
    wet = by_key["pgp_80_wet"]
    assert (wet.pred_area_m2, wet.iou, wet.precision, wet.recall) == (0.08, 0.5, 1.0, 0.5)
    poly = by_key["polygran_80"]
    assert (poly.pred_area_m2, poly.iou, poly.precision, poly.recall) == (0.0, 0.0, None, 0.0)


def _set_with_raster(tmp_path: Path, ref_data: JsonObject, regions: Json) -> Path:
    artifacts = make_artifacts(tmp_path / "artifacts")
    for job_id in ("a-walls0", "a-walls1", "a-other-page", "b-walls0"):
        put_artifact(artifacts, job_id, "walls.json", load_types_walls())
    write_ref_raster(tmp_path / "ref_raster.json", ref_data)
    sheet: JsonObject = {
        "id": "sheet-a",
        "rows_json": str(FIXTURES / "jobs.json"),
        "artifacts_dir": str(artifacts),
        "root_job_id": "a-root",
        "reference_raster": "ref_raster.json",
        "ignore_regions_pt": regions,
    }
    path = tmp_path / "set.json"
    path.write_text(json.dumps([sheet]), encoding="utf-8")
    return path


def test_set_loading_and_validation(tmp_path: Path) -> None:
    data = ref_raster_data(mm_per_pt=35.0)
    spec = load_set(_set_with_raster(tmp_path, data, [[5, 1, 3, 2]]))[0]
    assert spec.reference_raster == tmp_path / "ref_raster.json"
    assert spec.ignore_regions_pt == ((3.0, 1.0, 5.0, 2.0),)  # углы упорядочены
    with pytest.raises(ValueError, match="ignore_regions_pt"):
        load_set(_set_with_raster(tmp_path, data, [[1, 2, 3]]))
    path = tmp_path / "bad.json"
    path.write_text(
        json.dumps(
            [
                {
                    "id": "x",
                    "rows_json": "r",
                    "artifacts_dir": "a",
                    "ignore_regions_pt": [[0, 0, 1, 1]],
                }
            ]
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="без reference_raster"):
        load_set(path)


def test_run_report_and_determinism(tmp_path: Path) -> None:
    data = ref_raster_data(mm_per_pt=35.0)  # кадр как у walls-задания фикстуры: [1, 2, 35]
    set_path = _set_with_raster(tmp_path, data, [[0, -50, 40, -40]])
    out1, out2 = tmp_path / "out1", tmp_path / "out2"
    assert main(["run", "--set", str(set_path), "--out", str(out1)]) == 0
    assert main(["run", "--set", str(set_path), "--out", str(out2)]) == 0
    for name in ("metrics.json", "report.md"):
        assert (out1 / name).read_bytes() == (out2 / name).read_bytes()
    metrics = json.loads((out1 / "metrics.json").read_text(encoding="utf-8"))
    rc = metrics["sheets"][0]["raster_comparison"]
    assert rc["ref_file"] == "synthetic.pdf" and rc["ignore_regions_pt"] == [
        [0.0, -50.0, 40.0, -40.0]
    ]
    assert [r["key"] for r in rc["rows"]][5:] == [
        "masonry_80",
        "undistinguished_masonry_80",
        "outside_legend",
    ]
    assert metrics["summary"]["with_raster_reference"] == 1
    assert not any("кадр" in n for n in metrics["sheets"][0]["notes"])
    report = (out1 / "report.md").read_text(encoding="utf-8")
    assert "## Сравнение с растровым эталоном по типам легенды" in report
    assert "| вся кладка 80 мм (сумма типов) | 80 |" in report
    assert "| ПГП 80 | 80 | — | 0.24 | — | — | — | 100.0% | — | 3.0 |" in report
    assert "тип не различён" in report and "с растровым эталоном: 1" in report


def test_frame_mismatch_is_reported(tmp_path: Path) -> None:
    set_path = _set_with_raster(tmp_path, ref_raster_data(mm_per_pt=40.0), [])
    out = tmp_path / "out"
    assert main(["run", "--set", str(set_path), "--out", str(out)]) == 0
    notes = json.loads((out / "metrics.json").read_text(encoding="utf-8"))["sheets"][0]["notes"]
    assert any("не совпадает с кадром эталона" in n for n in notes)


def test_report_without_raster_has_no_section(tmp_path: Path) -> None:
    artifacts = make_artifacts(tmp_path / "artifacts")
    sheet = {"id": "s", "rows_json": str(FIXTURES / "jobs.json"), "artifacts_dir": str(artifacts)}
    path = tmp_path / "set.json"
    path.write_text(json.dumps([sheet]), encoding="utf-8")
    assert main(["run", "--set", str(path), "--out", str(tmp_path / "out")]) == 0
    report = (tmp_path / "out" / "report.md").read_text(encoding="utf-8")
    assert "растровым" not in report
