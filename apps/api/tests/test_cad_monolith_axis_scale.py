"""Юнит-тесты лёгкого расчёта масштаба по сетке осей КР (`monolith_axis_scale.py`)."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import sys
import uuid
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

from app.cad_worker import monolith_handler
from app.core.config import Settings
from app.domain import JobStatus, JobType
from app.models import Job

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT_PATH = REPO_ROOT / "tools" / "cad_engine" / "monolith_axis_scale.py"


def _load_axis_scale_module() -> ModuleType:
    spec = importlib.util.spec_from_file_location("monolith_axis_scale", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_fit_axis_grid_scale_rotation_90_agrees_two_directions() -> None:
    mod = _load_axis_scale_module()
    # 1:200 -> ~70.555556 mm/pt; rotation=90: цифры идут по Y, буквы по X.
    digits_y = [1983.75, 2122.06, 2260.95, 2399.31]
    letters_x = [417.21, 540.68, 668.24, 795.80]
    labels = [
        (300.0, (1983.75 + 2122.06) / 2, 9760),
        (300.0, (2122.06 + 2260.95) / 2, 9800),
        ((417.21 + 540.68) / 2, 2500.0, 8710),
        ((540.68 + 668.24) / 2, 2500.0, 9000),
        # Шумовая цифра внутри плана не должна ломать консенсус.
        (604.0, 2190.0, 900),
    ]
    res = mod.fit_axis_grid_scale(
        digits_coords=digits_y,
        letters_coords=letters_x,
        numeric_labels=labels,
        rotation_deg=90,
        printed_denominators=[200],
    )
    assert res["confirmed"] is True
    assert abs(res["scale_denominator_fitted"] - 200.0) < 0.2
    assert res["digits_controls"] == 2
    assert res["letters_controls"] == 2
    assert res["printed_scale_consistent"] is True


def test_fit_axis_grid_scale_rotation_0_and_printed_veto() -> None:
    mod = _load_axis_scale_module()
    # 1:100 -> ~35.277778 mm/pt; rotation=0: цифры по X, буквы по Y.
    digits_x = [100.0, 300.0, 500.0]  # 200 pt -> ~7055 mm
    letters_y = [200.0, 400.0]  # 200 pt -> ~7055 mm
    labels = [
        (200.0, 120.0, 7055),
        (400.0, 120.0, 7055),
        (60.0, 300.0, 7055),
    ]
    ok = mod.fit_axis_grid_scale(
        digits_coords=digits_x,
        letters_coords=letters_y,
        numeric_labels=labels,
        rotation_deg=0,
        printed_denominators=[100],
    )
    assert ok["confirmed"] is True
    assert abs(ok["scale_denominator_fitted"] - 100.0) < 0.2

    # Вето по печатной надписи: надпись только 1:200, реальные размеры 1:100 -> отказ.
    vetoed = mod.fit_axis_grid_scale(
        digits_coords=digits_x,
        letters_coords=letters_y,
        numeric_labels=labels,
        rotation_deg=0,
        printed_denominators=[200],
    )
    assert vetoed["confirmed"] is False
    assert vetoed["reason"] == "printed_scale_veto"


def test_fit_axis_grid_scale_requires_both_directions() -> None:
    mod = _load_axis_scale_module()
    # Есть только цифры, нет пролётов по буквам -> отказ.
    res = mod.fit_axis_grid_scale(
        digits_coords=[100.0, 300.0, 500.0],
        letters_coords=[200.0],
        numeric_labels=[(200.0, 120.0, 7055), (400.0, 120.0, 7055)],
        rotation_deg=0,
    )
    assert res["confirmed"] is False


async def test_compute_missing_axis_scales_attaches_new_and_keeps_existing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    gen_root = tmp_path / "generators"
    (gen_root / "cad_monolith").mkdir(parents=True)
    pdf_path = tmp_path / "source.pdf"
    pdf_path.write_bytes(b"%PDF-1.4")
    params_path = tmp_path / "params.json"
    params_path.write_text("{}", encoding="utf-8")

    existing_scale = tmp_path / "existing.json"
    existing_scale.write_text('{"existing": true}', encoding="utf-8")
    scale_files: dict[int, Path] = {1: existing_scale}

    seen_argv: list[str] = []

    def _write_fake_scales(out_dir: Path) -> None:
        out_dir.mkdir(parents=True, exist_ok=True)
        # Пишем валидный scale для стр. 2 (и невалидный для стр. 3).
        (out_dir / "p0002_scale.json").write_text(
            json.dumps(
                {
                    "schema": "quantor.cad_monolith.scale.v1",
                    "source": "axis_grid",
                    "status": "dimension_checks_passed",
                    "mm_per_pdf_point_fitted": 70.555,
                }
            ),
            encoding="utf-8",
        )
        (out_dir / "p0003_scale.json").write_text(
            json.dumps(
                {
                    "source": "printed_scale",
                    "status": "needs_review",
                    "mm_per_pdf_point_fitted": 70.0,
                }
            ),
            encoding="utf-8",
        )

    async def fake_run_while_owned(*args: Any, **kwargs: Any) -> tuple[int, bytes]:
        argv = args[4]
        seen_argv.extend(argv)
        out_dir = Path(argv[argv.index("--out-dir") + 1])
        await asyncio.to_thread(_write_fake_scales, out_dir)
        return 0, b'{"ok": true}'

    monkeypatch.setattr(monolith_handler, "_run_while_owned", fake_run_while_owned)
    settings = Settings(
        cad_engine_python=sys.executable,
        cad_generators_root=str(gen_root),
    )
    job = Job(
        id=uuid.uuid4(),
        workspace_id=uuid.uuid4(),
        project_id=uuid.uuid4(),
        job_type=JobType.CAD_MONOLITH,
        status=JobStatus.RUNNING,
        attempt=1,
        payload={},
    )
    dummy_session: Any = object()
    added = await monolith_handler._compute_missing_axis_scales(
        dummy_session,
        job,
        owner="w1",
        attempt=1,
        settings=settings,
        pdf=pdf_path,
        params_file=params_path,
        pages=[1, 2, 3],
        scale_files=scale_files,
        target_dir=tmp_path / "axis_scales",
    )
    assert added == [2]
    assert scale_files[1] == existing_scale
    assert 2 in scale_files
    assert 3 not in scale_files
    assert "--pages" in seen_argv and "1" not in seen_argv[seen_argv.index("--pages") :]


async def test_compute_missing_axis_scales_safe_fallback_on_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    gen_root = tmp_path / "generators"
    (gen_root / "cad_monolith").mkdir(parents=True)
    pdf_path = tmp_path / "source.pdf"
    pdf_path.write_bytes(b"%PDF-1.4")
    params_path = tmp_path / "params.json"
    params_path.write_text("{}", encoding="utf-8")

    async def fail_run(*args: Any, **kwargs: Any) -> tuple[int, bytes]:
        return 1, b"boom"

    monkeypatch.setattr(monolith_handler, "_run_while_owned", fail_run)
    settings = Settings(
        cad_engine_python=sys.executable,
        cad_generators_root=str(gen_root),
    )
    job = Job(
        id=uuid.uuid4(),
        workspace_id=uuid.uuid4(),
        project_id=uuid.uuid4(),
        job_type=JobType.CAD_MONOLITH,
        status=JobStatus.RUNNING,
        attempt=1,
        payload={},
    )
    scale_files: dict[int, Path] = {}
    dummy_session: Any = object()
    added = await monolith_handler._compute_missing_axis_scales(
        dummy_session,
        job,
        owner="w1",
        attempt=1,
        settings=settings,
        pdf=pdf_path,
        params_file=params_path,
        pages=[1],
        scale_files=scale_files,
        target_dir=tmp_path / "axis_scales",
    )
    assert added == []
    assert scale_files == {}
