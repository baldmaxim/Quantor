import pytest

from benchmark_outline.walls_metrics import compute_metrics

from .bench_support import clone, load_ref


def test_classes_nominals_and_no_nominal() -> None:
    m = compute_metrics(load_ref())
    assert m.generator == "synthetic.v1"
    assert list(m.classes) == ["masonry", "monolith", "partition", "glazing", "insulation"]
    masonry = m.classes["masonry"]
    assert (masonry.count, masonry.length_m) == (4, 6.6)
    assert masonry.area_m2 == pytest.approx(0.72)
    assert m.classes["monolith"].length_m == 2.4
    assert m.classes["glazing"].length_m == 0.8  # у остекления длина — length_mm
    assert m.kinds["monolith_column"].count == 1
    assert {k: v.length_m for k, v in m.nominals["masonry"].items()} == {
        "80": 2.0,
        "100": 4.0,
        "120": 0.4,
        "none": 0.2,
    }
    assert list(m.nominals["masonry"]) == ["80", "100", "120", "none"]
    assert m.masonry_no_nominal.length_m == 0.2


def test_rejected_doors_slab() -> None:
    m = compute_metrics(load_ref())
    assert (m.ai_rejected.count, m.ai_rejected.length_m) == (2, 0.443)
    assert m.ai_rejected_by_reason["thin"].count == 1
    assert m.doors.count == 2
    assert m.doors.by_status == {"no_data": 1, "ok": 1}
    assert m.doors.door_without_gap == 1
    assert m.openings_by_kind == {"door": 2, "gap": 1, "window": 1}
    assert m.slab_area_m2 == 10.0
    assert m.slab_holes == 1


def test_units_must_be_mm() -> None:
    walls = clone(load_ref())
    walls["units"] = "m"
    with pytest.raises(ValueError, match="mm"):
        compute_metrics(walls)


def test_empty_walls() -> None:
    m = compute_metrics({"units": "mm"})
    assert m.classes == {}
    assert m.slab_area_m2 is None
    assert m.masonry_no_nominal.count == 0
