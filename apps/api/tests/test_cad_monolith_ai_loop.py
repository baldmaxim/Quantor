"""Тесты полистовой ИИ-петли доработки монолита КР (`cad_monolith`)."""

from __future__ import annotations

import io
import json
import tarfile
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.cad_worker import monolith_ai_review
from app.cad_worker.monolith_handler import (
    _argv,
    _hints_non_empty,
    _requested_hints,
    _requested_max_iterations,
    _sanitize_note,
)
from app.contracts.cad_monolith import (
    CadMonolithJobCreate,
    CadMonolithSheetHints,
    MonolithAiFinding,
    MonolithAiReviewReport,
)
from app.domain import JobStatus, JobType, RegionShape
from app.models import Job, Region, Sheet
from tests.conftest import FakeObjectStorage, clean_settings, make_context
from tests.test_cad_monolith_worker import (
    PARAMS,
    _base_url,
    _run_worker,
    monolith_settings,
)
from tests.test_cad_qa import BROKEN_PDF, _upload

AI_LOOP_STUB = """
import argparse, json, pathlib, sys

parser = argparse.ArgumentParser()
parser.add_argument("--pdf")
parser.add_argument("--pages", nargs="*")
parser.add_argument("--params")
parser.add_argument("--out")
parser.add_argument("--hints", default=None)
parser.add_argument("--render-overlay", default=None)
args = parser.parse_args()

here = pathlib.Path(__file__).parent
log_file = here / "invocations.jsonl"
hints_payload = None
if args.hints:
    hints_payload = json.loads(pathlib.Path(args.hints).read_text(encoding="utf-8"))
with log_file.open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({
        "pages": args.pages,
        "has_hints": args.hints is not None,
        "hints": hints_payload,
        "has_render_overlay": args.render_overlay is not None,
    }) + "\\n")

out_dir = pathlib.Path(args.out)
out_dir.mkdir(parents=True, exist_ok=True)
if args.render_overlay:
    ov_dir = pathlib.Path(args.render_overlay)
    ov_dir.mkdir(parents=True, exist_ok=True)
    for page_str in (args.pages or ["1"]):
        p = int(page_str)
        (ov_dir / f"p{p:04d}_clean.png").write_bytes(b"\\x89PNG\\r\\n\\x1a\\nclean")
        (ov_dir / f"p{p:04d}_overlay.png").write_bytes(b"\\x89PNG\\r\\n\\x1a\\noverlay")

doc = {
    "schema": "cad_monolith.pages.v1",
    "generator_version": "cad_monolith.v0.2",
    "pages": [
        {
            "page": 1,
            "status": "ok",
            "sheet": {
                "kind": "vertical",
                "mode": "vector_hatch",
                "title": "Схема стен",
                "title_elevations": [3.3],
            },
            "axes": {
                "x_pt": {"1": 100.0, "2": 500.0},
                "y_pt": {"А": 80.0, "Б": 400.0},
                "coord_base": {"buildings": {"k1": {}}},
            },
            "elements": [
                {
                    "id": "p1_w1",
                    "class": "wall",
                    "area_m2": 10.0,
                    "polygons_pt": [[[[10.0, 10.0], [100.0, 10.0], [100.0, 30.0], [10.0, 30.0]]]],
                    "details": {"thickness_mm": 200},
                }
            ],
            "totals": {"wall": {"n": 1, "area_m2": 10.0}},
            "diagnostics": {
                "page_size_pt": [1000.0, 500.0],
                "rotation": 0,
                "window_pt": [0.0, 0.0, 1000.0, 500.0],
            },
        }
    ],
}
(out_dir / "monolith_pages.json").write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
"""


@pytest.fixture
def ai_loop_tools(tmp_path: Path) -> Path:
    root = tmp_path / "tools" / "cad_monolith"
    (root / "params").mkdir(parents=True)
    (root / "params" / "v1.json").write_text(json.dumps(PARAMS), encoding="utf-8")
    (root / "run_monolith.py").write_text(AI_LOOP_STUB, encoding="utf-8")
    return root


# ------------------------------------------------------------------ контракты


def test_hints_and_job_create_validation() -> None:
    valid = CadMonolithSheetHints(
        exclude_bboxes_pt=[[10.0, 20.0, 30.0, 40.0]],
        missing_wall_bboxes_pt=[[0.0, 0.0, 50.0, 25.0]],
        close_gap_px=5,
        max_cell_m2=4.5,
    )
    assert valid.close_gap_px == 5
    assert valid.max_cell_m2 == pytest.approx(4.5)

    with pytest.raises(ValidationError):
        CadMonolithSheetHints(exclude_bboxes_pt=[[30.0, 20.0, 10.0, 40.0]])
    with pytest.raises(ValidationError):
        CadMonolithSheetHints(missing_wall_bboxes_pt=[[10.0, 20.0, 30.0]])
    with pytest.raises(ValidationError):
        CadMonolithSheetHints(exclude_bboxes_pt=[[0.0, 0.0, 1.0, 1.0]] * 65)
    with pytest.raises(ValidationError):
        CadMonolithSheetHints(close_gap_px=0)
    with pytest.raises(ValidationError):
        CadMonolithSheetHints(max_cell_m2=15.0)

    # ИИ-доработка только по одному листу.
    with pytest.raises(ValidationError, match="строго по одному листу"):
        CadMonolithJobCreate(run_ai_review=True)
    with pytest.raises(ValidationError, match="строго по одному листу"):
        CadMonolithJobCreate(page_indexes=[1, 2], run_ai_review=True)
    ok = CadMonolithJobCreate(page_indexes=[1], run_ai_review=True, max_iterations=4)
    assert ok.run_ai_review is True
    assert ok.max_iterations == 4

    with pytest.raises(ValidationError, match="строго по одному листу"):
        CadMonolithJobCreate(stage_mode="ai_review")
    with pytest.raises(ValidationError, match="строго по одному листу"):
        CadMonolithJobCreate(stage_mode="ai_review", page_indexes=[1, 2])
    ok_stage = CadMonolithJobCreate(stage_mode="ai_review", page_indexes=[1])
    assert ok_stage.run_ai_review is True
    assert ok_stage.stage_mode == "ai_review"

    with pytest.raises(ValidationError):
        MonolithAiFinding(kind="missing_wall", bbox_norm=[0.5, 0.2, 0.4, 0.8], note="bad")
    with pytest.raises(ValidationError):
        MonolithAiFinding(kind="missing_wall", bbox_norm=[-0.1, 0.2, 0.4, 0.8], note="bad")
    with pytest.raises(ValidationError):
        MonolithAiReviewReport(
            verdict="needs_correction",
            summary="too many",
            findings=[
                MonolithAiFinding(kind="missing_wall", bbox_norm=[0.1, 0.1, 0.2, 0.2], note="x")
            ]
            * 41,
        )

    # Алиасы формата MiniMax (verdict=defects, type->kind, comment->note).
    minimax_report = MonolithAiReviewReport.model_validate(
        {
            "verdict": "defects",
            "sheet": "КР2",
            "summary": "Найдены ложные ступени",
            "findings": [
                {
                    "type": "false_element",
                    "bbox_norm": [0.302, 0.342, 0.326, 0.403],
                    "comment": "Лестничный марш залит как ядро",
                }
            ],
        }
    )
    assert minimax_report.verdict == "needs_correction"
    assert len(minimax_report.findings) == 1
    assert minimax_report.findings[0].kind == "false_element"
    assert minimax_report.findings[0].note == "Лестничный марш залит как ядро"


# ------------------------------------------------------------------ геометрия и tar


def _normalize_monolith_point(
    x: float, y: float, width: float, height: float, rot: int
) -> tuple[float, float]:
    """Прямое преобразование `normalizeMonolithPoint` для проверки обратимости."""
    r = rot % 360
    if r == 0:
        return x / width, y / height
    if r == 90:
        return (width - y) / width, x / height
    if r == 180:
        return (width - x) / width, (height - y) / height
    if r == 270:
        return y / width, (height - x) / height
    raise AssertionError(rot)


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_denormalize_bbox_to_mediabox_inverts_normalize_point(rotation: int) -> None:
    width, height = 1000.0, 500.0
    x0, y0, x1, y1 = 120.0, 80.0, 420.0, 260.0
    u_a, v_a = _normalize_monolith_point(x0, y0, width, height, rotation)
    u_b, v_b = _normalize_monolith_point(x1, y1, width, height, rotation)
    bbox_norm = [min(u_a, u_b), min(v_a, v_b), max(u_a, u_b), max(v_a, v_b)]

    restored = monolith_ai_review.denormalize_bbox_to_mediabox(bbox_norm, [width, height], rotation)
    assert restored == pytest.approx([x0, y0, x1, y1])


def test_bbox_iou_and_merge_findings_deduplication() -> None:
    assert monolith_ai_review.bbox_iou([0, 0, 10, 10], [0, 0, 10, 10]) == pytest.approx(1.0)
    assert monolith_ai_review.bbox_iou([0, 0, 10, 10], [20, 20, 30, 30]) == pytest.approx(0.0)
    assert monolith_ai_review.bbox_iou([0, 0, 10, 10], [5, 0, 15, 10]) == pytest.approx(
        50.0 / 150.0
    )

    initial = CadMonolithSheetHints(close_gap_px=4, max_cell_m2=2.5)
    findings = [
        MonolithAiFinding(kind="missing_wall", bbox_norm=[0.1, 0.2, 0.3, 0.4], note="wall gap"),
        MonolithAiFinding(kind="missing_core", bbox_norm=[0.5, 0.5, 0.7, 0.8], note="core"),
        MonolithAiFinding(kind="false_element", bbox_norm=[0.8, 0.8, 0.95, 0.95], note="stamp"),
    ]
    updated, added = monolith_ai_review.merge_findings_into_hints(
        initial, findings, page_size_pt=[1000.0, 500.0], rotation=0
    )
    assert added == 3
    assert updated.close_gap_px == 4
    assert updated.max_cell_m2 == pytest.approx(2.5)
    assert len(updated.missing_wall_bboxes_pt) == 2
    assert updated.missing_wall_bboxes_pt[0] == pytest.approx([100.0, 100.0, 300.0, 200.0])
    assert len(updated.exclude_bboxes_pt) == 1
    assert updated.exclude_bboxes_pt[0] == pytest.approx([800.0, 400.0, 950.0, 475.0])

    # Повторные близкие рамки (IoU >= 0.5) не добавляются (гейт застоя).
    duplicate_findings = [
        MonolithAiFinding(kind="missing_column", bbox_norm=[0.11, 0.2, 0.3, 0.4], note="dup"),
        MonolithAiFinding(kind="false_element", bbox_norm=[0.8, 0.8, 0.94, 0.95], note="dup stamp"),
    ]
    again, added_again = monolith_ai_review.merge_findings_into_hints(
        updated, duplicate_findings, page_size_pt=[1000.0, 500.0], rotation=0
    )
    assert added_again == 0
    assert again == updated


async def test_build_review_tar_and_skip_without_ssh(tmp_path: Path) -> None:
    clean = tmp_path / "clean.png"
    overlay = tmp_path / "overlay.png"
    clean.write_bytes(b"clean-bytes")
    overlay.write_bytes(b"overlay-bytes")

    raw_tar = monolith_ai_review.build_review_tar(
        clean, overlay, {"page": 1}, iteration=1, max_iterations=3
    )
    with tarfile.open(fileobj=io.BytesIO(raw_tar), mode="r") as archive:
        names = set(archive.getnames())
    assert names == {"clean.png", "overlay.png", "summary.json", "prompt.txt", "schema.json"}

    # Без cad_review_ssh_config — мягкий пропуск (None).
    report = await monolith_ai_review.run_monolith_ai_review(
        clean,
        overlay,
        {"page": 1},
        project_id=uuid.uuid4(),
        iteration=1,
        max_iterations=3,
        settings=clean_settings(cad_review_ssh_config=""),
    )
    assert report is None


async def test_ai_review_allowed_for_any_project_when_ssh_configured(tmp_path: Path) -> None:
    ssh_cfg = str(tmp_path / "ssh_config")
    any_project_id = uuid.uuid4()
    other_project_id = uuid.uuid4()

    # Без SSH-конфига — недоступно.
    assert not monolith_ai_review.is_project_allowed_for_ai_review(
        any_project_id, clean_settings(cad_review_ssh_config="")
    )
    # С настроенным SSH — моментально доступно для любого проекта без правки CAD_AI_LOOP в .env.
    settings_ssh = clean_settings(cad_review_ssh_config=ssh_cfg, cad_ai_loop="")
    assert monolith_ai_review.is_project_allowed_for_ai_review(any_project_id, settings_ssh)
    assert monolith_ai_review.is_project_allowed_for_ai_review(other_project_id, settings_ssh)
    pilot = monolith_ai_review.resolve_monolith_ai_pilot(any_project_id, settings_ssh)
    assert pilot is not None and pilot[0] == ssh_cfg
    assert (
        monolith_ai_review.resolve_monolith_ai_pilot(
            any_project_id, clean_settings(cad_review_ssh_config="")
        )
        is None
    )
    prompt = monolith_ai_review._build_prompt(iteration=1, max_iterations=3)
    assert "plan_regions_norm" in prompt and "legend_notes" in prompt and "axes" in prompt


def test_handler_argv_and_payload_helpers(ai_loop_tools: Path, tmp_path: Path) -> None:
    settings = monolith_settings(ai_loop_tools, tmp_path)
    pdf = tmp_path / "source.pdf"
    params = ai_loop_tools / "params" / "v1.json"
    out_dir = tmp_path / "out"
    hints_file = tmp_path / "hints.json"
    overlays_dir = tmp_path / "overlays"

    argv = _argv(
        settings,
        source=pdf,
        params=params,
        out_dir=out_dir,
        pages=[3],
        hints_file=hints_file,
        render_overlay_dir=overlays_dir,
    )
    assert "--hints" in argv and str(hints_file) in argv
    assert "--render-overlay" in argv and str(overlays_dir) in argv
    assert "--pages" in argv and "3" in argv

    job = Job(
        job_type=JobType.CAD_MONOLITH,
        payload={
            "hints": {"close_gap_px": 5, "exclude_bboxes_pt": [[1.0, 2.0, 3.0, 4.0]]},
            "max_iterations": 4,
        },
    )
    parsed_hints = _requested_hints(job)
    assert parsed_hints is not None and _hints_non_empty(parsed_hints)
    assert parsed_hints.close_gap_px == 5
    assert _requested_max_iterations(job) == 4
    assert _hints_non_empty(CadMonolithSheetHints()) is False
    assert _sanitize_note("  Стена\x00 пропущена \x00 ") == "Стена пропущена"


# ------------------------------------------------------------------ полный цикл воркера


async def test_worker_passes_hints_without_ai_review(
    db_session: AsyncSession,
    build_api: Callable[..., AsyncClient],
    fake_storage: FakeObjectStorage,
    ai_loop_tools: Path,
    tmp_path: Path,
) -> None:
    settings = monolith_settings(ai_loop_tools, tmp_path)
    async with build_api(make_context(), settings=settings) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
        base = _base_url(project_id, revision_id)

        resp = await api.post(
            f"{base}/jobs",
            json={
                "page_indexes": [1],
                "hints": {
                    "exclude_bboxes_pt": [[10.0, 20.0, 100.0, 80.0]],
                    "close_gap_px": 6,
                },
            },
        )
        assert resp.status_code == 202, resp.text
        job_id = resp.json()["job_id"]

        job = await _run_worker(db_session, fake_storage, settings, job_id)
        assert job.status is JobStatus.SUCCEEDED, (job.error_code, job.error_message)

        invocations = [
            json.loads(line)
            for line in (ai_loop_tools / "invocations.jsonl").read_text().splitlines()
        ]
        assert len(invocations) == 1
        assert invocations[0]["has_hints"] is True
        assert invocations[0]["has_render_overlay"] is False
        assert invocations[0]["hints"]["close_gap_px"] == 6
        assert invocations[0]["hints"]["exclude_bboxes_pt"] == [[10.0, 20.0, 100.0, 80.0]]


async def test_ai_loop_two_iterations_until_clean(
    db_session: AsyncSession,
    build_api: Callable[..., AsyncClient],
    fake_storage: FakeObjectStorage,
    ai_loop_tools: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = monolith_settings(ai_loop_tools, tmp_path)
    reports = [
        MonolithAiReviewReport(
            verdict="needs_correction",
            summary="Пропущена стена и захвачен штамп",
            findings=[
                MonolithAiFinding(
                    kind="missing_wall", bbox_norm=[0.1, 0.2, 0.3, 0.4], note="Разрыв стены"
                ),
                MonolithAiFinding(
                    kind="false_element", bbox_norm=[0.8, 0.8, 0.9, 0.9], note="Штамп"
                ),
            ],
        ),
        MonolithAiReviewReport(
            verdict="clean",
            summary="Все стены и ядра на месте",
            findings=[],
        ),
    ]
    calls: list[int] = []

    async def fake_review(
        clean_png: Path,
        overlay_png: Path,
        sheet_summary: dict[str, Any],
        *,
        project_id: uuid.UUID,
        iteration: int,
        max_iterations: int,
        settings: Any,
    ) -> MonolithAiReviewReport | None:
        assert clean_png.name == "p0001_clean.png" and overlay_png.name == "p0001_overlay.png"
        assert sheet_summary["page"] == 1
        calls.append(iteration)
        return reports[iteration - 1]

    monkeypatch.setattr(monolith_ai_review, "run_monolith_ai_review", fake_review)

    async with build_api(make_context(), settings=settings) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
        base = _base_url(project_id, revision_id)

        resp = await api.post(
            f"{base}/jobs",
            json={"page_indexes": [1], "run_ai_review": True, "max_iterations": 3},
        )
        assert resp.status_code == 202, resp.text
        job = await _run_worker(db_session, fake_storage, settings, resp.json()["job_id"])
        assert job.status is JobStatus.SUCCEEDED, (job.error_code, job.error_message)
        assert calls == [1, 2]

        invocations = [
            json.loads(line)
            for line in (ai_loop_tools / "invocations.jsonl").read_text().splitlines()
        ]
        assert len(invocations) == 2
        assert invocations[0]["has_render_overlay"] is True
        assert invocations[0]["has_hints"] is False
        assert invocations[1]["has_render_overlay"] is True
        assert invocations[1]["has_hints"] is True
        assert invocations[1]["hints"]["missing_wall_bboxes_pt"] == [[100.0, 100.0, 300.0, 200.0]]
        assert invocations[1]["hints"]["exclude_bboxes_pt"] == [[800.0, 400.0, 900.0, 450.0]]

        sheets = (await api.get(f"{base}/sheets")).json()["sheets"]
        assert len(sheets) == 1
        assert sheets[0]["mask_status"] == "ready"
        assert any("ИИ-петля (2 кр.): clean" in note for note in sheets[0]["qa_notes"])


async def test_ai_loop_stagnation_gate_sets_needs_review(
    db_session: AsyncSession,
    build_api: Callable[..., AsyncClient],
    fake_storage: FakeObjectStorage,
    ai_loop_tools: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = monolith_settings(ai_loop_tools, tmp_path)
    repeated = MonolithAiReviewReport(
        verdict="needs_correction",
        summary="Стена всё ещё пропущена",
        findings=[
            MonolithAiFinding(
                kind="missing_wall", bbox_norm=[0.2, 0.2, 0.4, 0.4], note="Дырка у оси А"
            )
        ],
    )
    calls: list[int] = []

    async def fake_review(
        clean_png: Path,
        overlay_png: Path,
        sheet_summary: dict[str, Any],
        *,
        project_id: uuid.UUID,
        iteration: int,
        max_iterations: int,
        settings: Any,
    ) -> MonolithAiReviewReport | None:
        calls.append(iteration)
        return repeated

    monkeypatch.setattr(monolith_ai_review, "run_monolith_ai_review", fake_review)

    async with build_api(make_context(), settings=settings) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
        base = _base_url(project_id, revision_id)

        resp = await api.post(
            f"{base}/jobs",
            json={"page_indexes": [1], "run_ai_review": True, "max_iterations": 4},
        )
        assert resp.status_code == 202
        job = await _run_worker(db_session, fake_storage, settings, resp.json()["job_id"])
        assert job.status is JobStatus.SUCCEEDED
        # Круг 1 добавил рамку; круг 2 дал дубликат (added_count == 0) -> стоп без круга 3 и 4.
        assert calls == [1, 2]

        sheets = (await api.get(f"{base}/sheets")).json()["sheets"]
        assert sheets[0]["mask_status"] == "needs_review"
        assert any("нет новых рамок" in note for note in sheets[0]["qa_notes"])
        assert any("[missing_wall] Дырка у оси А" in note for note in sheets[0]["qa_notes"])


async def test_ai_loop_soft_skip_when_ssh_not_configured(
    db_session: AsyncSession,
    build_api: Callable[..., AsyncClient],
    fake_storage: FakeObjectStorage,
    ai_loop_tools: Path,
    tmp_path: Path,
) -> None:
    settings = monolith_settings(ai_loop_tools, tmp_path)
    async with build_api(make_context(), settings=settings) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
        base = _base_url(project_id, revision_id)

        resp = await api.post(
            f"{base}/jobs",
            json={"page_indexes": [1], "run_ai_review": True, "max_iterations": 3},
        )
        assert resp.status_code == 202
        job = await _run_worker(db_session, fake_storage, settings, resp.json()["job_id"])
        assert job.status is JobStatus.SUCCEEDED

        sheets = (await api.get(f"{base}/sheets")).json()["sheets"]
        assert sheets[0]["mask_status"] == "ready"
        assert "ИИ-проверка не настроена в окружении" in sheets[0]["qa_notes"]
        assert sheets[0]["ai_reviewed"] is False


async def test_ai_review_stage_mode_passes_axes_and_region_context_to_summary(
    db_session: AsyncSession,
    build_api: Callable[..., AsyncClient],
    fake_storage: FakeObjectStorage,
    ai_loop_tools: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = monolith_settings(ai_loop_tools, tmp_path)
    seen_summary: dict[str, Any] = {}

    async def fake_review(
        clean_png: Path,
        overlay_png: Path,
        sheet_summary: dict[str, Any],
        *,
        project_id: uuid.UUID,
        iteration: int,
        max_iterations: int,
        settings: Any,
    ) -> MonolithAiReviewReport:
        _ = (clean_png, overlay_png, project_id, iteration, max_iterations, settings)
        seen_summary.update(sheet_summary)
        return MonolithAiReviewReport(verdict="clean", summary="Ок по осям", findings=[])

    monkeypatch.setattr(monolith_ai_review, "run_monolith_ai_review", fake_review)

    async with build_api(make_context(), settings=settings) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
        rev_uuid = uuid.UUID(revision_id)
        sheet0 = Sheet(revision_id=rev_uuid, page_index=0)
        db_session.add(sheet0)
        await db_session.flush()
        db_session.add_all(
            [
                Region(
                    sheet_id=sheet0.id,
                    external_block_id="p1",
                    ordinal=1,
                    block_type="image",
                    shape_type=RegionShape.RECTANGLE,
                    coords_norm=[0.0, 0.0, 0.8, 0.8],
                    raw_content_md="План стен",
                    legacy_metadata={},
                ),
                Region(
                    sheet_id=sheet0.id,
                    external_block_id="leg1",
                    ordinal=2,
                    block_type="text",
                    shape_type=RegionShape.RECTANGLE,
                    coords_norm=[0.82, 0.1, 0.98, 0.4],
                    raw_content_md="Условные обозначения: бетон B25 стены t=200",
                    legacy_metadata={},
                ),
            ]
        )
        await db_session.commit()

        base = _base_url(project_id, revision_id)
        resp = await api.post(
            f"{base}/jobs",
            json={"page_indexes": [1], "stage_mode": "ai_review"},
        )
        assert resp.status_code == 202, resp.text
        assert resp.json()["stage_mode"] == "ai_review"
        job = await _run_worker(db_session, fake_storage, settings, resp.json()["job_id"])
        assert job.status is JobStatus.SUCCEEDED, (job.error_code, job.error_message)

        assert seen_summary["axes"] == {"x": ["1", "2"], "y": ["А", "Б"]}
        assert seen_summary["plan_regions_norm"] == [[0.0, 0.0, 0.8, 0.8]]
        assert any("B25" in note for note in seen_summary["legend_notes"])

        sheets_resp = (await api.get(f"{base}/sheets")).json()
        assert sheets_resp["sheets"][0]["ai_reviewed"] is True
        assert sheets_resp["pipeline_stages"]["ai_reviewed_pages"] == 1
