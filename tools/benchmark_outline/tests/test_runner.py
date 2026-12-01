import json
from pathlib import Path

from benchmark_outline.cli import main
from benchmark_outline.runner import load_set

from .bench_support import FIXTURES, clone, load_ref, make_artifacts


def _write_set(tmp_path: Path, reference: bool) -> Path:
    artifacts = make_artifacts(tmp_path / "artifacts")
    sheets = [
        {
            "id": "sheet-a",
            "rows_json": str(FIXTURES / "jobs.json"),
            "artifacts_dir": str(artifacts),
            "root_job_id": "a-root",
        },
        {
            "id": "sheet-b",
            "rows_json": str(FIXTURES / "jobs.json"),
            "artifacts_dir": str(artifacts),
        },
    ]
    if reference:
        ref_path = tmp_path / "ref.json"
        ref_path.write_text(json.dumps(clone(load_ref())), encoding="utf-8")
        sheets[0]["reference_walls"] = "ref.json"  # относительно каталога set.json
    path = tmp_path / "set.json"
    path.write_text(json.dumps(sheets), encoding="utf-8")
    return path


def test_load_set_relative_paths(tmp_path: Path) -> None:
    specs = load_set(_write_set(tmp_path, reference=True))
    assert [s.id for s in specs] == ["sheet-a", "sheet-b"]
    assert specs[0].reference_walls == tmp_path / "ref.json"
    assert specs[1].reference_walls is None


def test_run_output_is_deterministic(tmp_path: Path) -> None:
    set_path = _write_set(tmp_path, reference=True)
    out1, out2 = tmp_path / "out1", tmp_path / "out2"
    assert main(["run", "--set", str(set_path), "--out", str(out1)]) == 0
    assert main(["run", "--set", str(set_path), "--out", str(out2)]) == 0
    for name in ("metrics.json", "report.md"):
        assert (out1 / name).read_bytes() == (out2 / name).read_bytes()


def test_report_content(tmp_path: Path) -> None:
    out = tmp_path / "out"
    assert main(["run", "--set", str(_write_set(tmp_path, reference=True)), "--out", str(out)]) == 0
    metrics = json.loads((out / "metrics.json").read_text(encoding="utf-8"))
    a, b = metrics["sheets"]
    assert a["comparison"]["iou_by_class"]["masonry"]["iou"] == 1.0
    assert b["comparison"] is None
    assert metrics["summary"]["with_reference"] == 1
    assert metrics["targets"] == {"cost_usd": 1.5, "minutes": 5.0}
    lines = (out / "report.md").read_text(encoding="utf-8").splitlines()
    row_a = next(line for line in lines if line.startswith("| sheet-a | model-x | 1.75 | 10.0 |"))
    assert "6.6" in row_a
    cmp_b = next(line for line in lines if line.startswith("| sheet-b | — | — |"))
    assert cmp_b.count("—") == 8
    assert any("цель ≤ 1.50" in line for line in lines)


def test_bad_set_returns_error(tmp_path: Path) -> None:
    path = tmp_path / "set.json"
    path.write_text(json.dumps([{"id": "x"}]), encoding="utf-8")
    assert main(["run", "--set", str(path), "--out", str(tmp_path / "out")]) == 2
