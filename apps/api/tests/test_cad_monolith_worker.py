"""Монолит КР (`cad_monolith`): постановка задания, cad-worker, публикация масок и листов.

Генератор не нужен: `cad_monolith/run_monolith.py` подменён заглушкой, которая пишет
`monolith_pages.json` (синтетика) по CLI-контракту (`--pdf`, `--pages`, `--params`, `--out`).
"""

from __future__ import annotations

import hashlib
import json
import sys
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.cad_worker import HANDLERS
from app.cad_worker.handler import CadError
from app.cad_worker.monolith_handler import (
    _argv,
    _confirmed_scale_factor,
    _verified_output,
    execute_cad_monolith,
)
from app.core.config import Settings
from app.domain import URGENT_JOB_TYPES, JobStatus, JobType
from app.errors import DomainError
from app.main import create_app
from app.models import Job
from app.models.cad_monolith import CadMonolithSheet
from app.services import cad as cad_service
from app.services import cad_monolith
from app.services import jobs as jobs_service
from tests.conftest import FakeObjectStorage, clean_settings, make_context
from tests.test_cad_qa import BROKEN_PDF, _upload

PARAMS = {"min_wall_area_m2": {"value": 0.1, "unit": "m2", "source": "assumed"}}

STUB = """
import argparse, json, pathlib, sys

parser = argparse.ArgumentParser()
parser.add_argument("--pdf")
parser.add_argument("--pages", nargs="*")
parser.add_argument("--scale", action="append", default=[])
parser.add_argument("--params")
parser.add_argument("--out")
args = parser.parse_args()
here = pathlib.Path(__file__).parent
mode = (here / "mode").read_text().strip() if (here / "mode").exists() else ""
for name in ("pdf", "params"):
    if not pathlib.Path(getattr(args, name)).is_file():
        print(json.dumps({"code": "input_missing", "message": name}), file=sys.stderr)
        sys.exit(2)
scales_seen = {}
for item in args.scale:
    page_str, sep, scale_path = item.partition("=")
    if not sep or not pathlib.Path(scale_path).is_file():
        print(json.dumps({"code": "scale_missing", "message": item}), file=sys.stderr)
        sys.exit(2)
    scales_seen[int(page_str)] = json.loads(pathlib.Path(scale_path).read_text(encoding="utf-8"))
out_dir = pathlib.Path(args.out)
out_dir.mkdir(parents=True, exist_ok=True)
(here / "args.json").write_text(json.dumps({
    "pages": args.pages,
    "scales": scales_seen,
    "out_is_dir": out_dir.is_dir(),
    "params_name": pathlib.Path(args.params).name,
}))
if mode == "fail":
    print("служебная строка", file=sys.stderr)
    print(json.dumps({"code": "monolith_input_error", "message": "pdf has no sheets"}),
          file=sys.stderr)
    sys.exit(2)

pages = [
    {
        "page": 1,
        "status": "ok",
        "sheet": {
            "kind": "vertical",
            "mode": "vector_hatch",
            "title": "Схема расположения стен на отм. +3.300",
            "title_elevations": [3.3],
        },
        "axes": {"coord_base": {"buildings": {"k2": {}, "k1": {}}}},
        "elements": [
            {
                "id": "p1_w1",
                "class": "wall",
                "area_m2": 12.5,
                "polygons_pt": [[[[10.0, 10.0], [100.0, 10.0], [100.0, 30.0], [10.0, 30.0]]]],
                "details": {"thickness_mm": 200},
            },
            {
                "id": "p1_empty",
                "class": "column",
                "area_m2": None,
                "polygons_pt": [],
                "details": {},
            },
        ],
        "totals": {"wall": {"n": 1, "area_m2": 12.5}},
        "diagnostics": {
            "page_size_pt": [1190.55, 841.89],
            "rotation": 0,
            "window_pt": [0.0, 0.0, 1190.55, 841.89],
        },
    },
    {
        "page": 2,
        "status": "no_elements",
        "sheet": {
            "kind": "horizontal",
            "mode": "revit_raster_tiles",
            "title": "Плита перекрытия",
            "title_elevations": [],
        },
        "axes": {"coord_base": {"buildings": {}}},
        "elements": [],
        "totals": {},
        "diagnostics": {"page_size_pt": [1190.55, 841.89], "rotation": 90, "window_pt": None},
    },
]
if args.pages:
    wanted = {int(p) for p in args.pages}
    pages = [p for p in pages if p["page"] in wanted]
if mode == "bad_page":
    pages[0]["page"] = 7
if mode == "nan":
    pages[0]["elements"][0]["area_m2"] = float("nan")
if mode == "nul":
    pages[0]["sheet"]["title"] = "Стены\\u0000"

doc = {
    "schema": "cad_monolith.pages.v0" if mode == "bad_schema" else "cad_monolith.pages.v1",
    "generator_version": "cad_monolith.v9.9" if mode == "bad_version" else "cad_monolith.v0.2",
    "pages": pages,
}
(out_dir / "monolith_pages.json").write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
"""


@pytest.fixture
def monolith_tools(tmp_path: Path) -> Path:
    """Параметры и заглушка CLI монолита."""
    root = tmp_path / "tools" / "cad_monolith"
    (root / "params").mkdir(parents=True)
    (root / "params" / "v1.json").write_text(json.dumps(PARAMS), encoding="utf-8")
    (root / "run_monolith.py").write_text(STUB, encoding="utf-8")
    return root


def _write_pins(tmp_path: Path, params: Path | None) -> str:
    generators: dict[str, Any] = {"path": "generators"}
    if params is not None:
        raw = params.read_bytes()
        generators["cad_monolith"] = {
            "generator_version": "cad_monolith.v0.2",
            "params_path": f"generators/cad_monolith/params/{params.name}",
            "params_sha256": hashlib.sha256(raw).hexdigest(),
            "params_canonical_sha256": cad_service.params_sha256(json.loads(raw)),
        }
    target = tmp_path / "pins.json"
    target.write_text(
        json.dumps({"schema": "quantor.cad_engine.pins.v1", "generators": generators}),
        encoding="utf-8",
    )
    return str(target)


def monolith_settings(
    tools: Path, tmp_path: Path, *, flag: bool = True, pinned: bool = True
) -> Settings:
    return clean_settings(
        environment="test",
        feature_flags="cad.export=true" if flag else "",
        cad_engine_python=sys.executable,
        cad_monolith_runner=str(tools / "run_monolith.py"),
        cad_monolith_params=str(tools / "params" / "v1.json"),
        cad_engine_pins=_write_pins(tmp_path, tools / "params" / "v1.json" if pinned else None),
        cad_work_root=str(tmp_path / "work"),
        cad_total_timeout_seconds=60,
    )


async def _run_worker(
    session: AsyncSession, storage: FakeObjectStorage, settings: Settings, job_id: str
) -> Job:
    job = await jobs_service.claim(
        session,
        worker_id="cad-monolith-test",
        job_types=[t.value for t in HANDLERS],
        lease_seconds=600,
    )
    await session.commit()
    assert job is not None and str(job.id) == job_id
    handler = HANDLERS[job.job_type]
    assert handler is execute_cad_monolith
    job = await handler(session, job, storage, settings)
    await session.commit()
    return job


def _base_url(project_id: str, revision_id: str) -> str:
    return f"/api/v1/projects/{project_id}/revisions/{revision_id}/cad/monolith"


def _set_mode(tools: Path, mode: str) -> None:
    (tools / "mode").write_text(mode, encoding="utf-8")


# ------------------------------------------------------------------ без базы


def test_monolith_routes_and_job_type_are_registered() -> None:
    paths = create_app(clean_settings()).openapi()["paths"]
    base = "/api/v1/projects/{project_id}/revisions/{revision_id}/cad/monolith"
    assert f"{base}/jobs" in paths
    assert "post" in paths[f"{base}/jobs"]
    assert f"{base}/sheets" in paths
    assert f"{base}/sheets/{{page_index}}/masks" in paths
    assert f"{base}/sheets/{{page_index}}" in paths
    assert HANDLERS[JobType.CAD_MONOLITH] is execute_cad_monolith
    assert JobType.CAD_MONOLITH.value == "cad_monolith"
    assert JobType.CAD_MONOLITH in URGENT_JOB_TYPES


def test_idempotency_key_depends_on_pages_params_and_version_but_not_on_order() -> None:
    revision = uuid.uuid4()

    def key(pages: list[int] | None, params: str = "p", version: str = "v") -> str:
        return cad_monolith.idempotency_key(
            revision, params_sha256=params, generator_version=version, page_indexes=pages
        )

    assert key([3, 1, 2]) == key([1, 2, 3])
    assert key(None).startswith("cadmonolith:")
    assert len({key(None), key([1]), key([1, 2]), key([1], "q"), key([1], "p", "w")}) == 5


def test_real_pins_contains_cad_monolith() -> None:
    params = cad_monolith.load_params(clean_settings())
    assert params.generator_version.startswith("cad_monolith.v")
    assert params.sha256 == "b59674b29942b384c132262f519093d11d9428e68011315c0fbacf1e685a4a04"


def test_normalized_pages_and_masks_storage_key() -> None:
    assert cad_monolith.normalized_pages(None) is None
    assert cad_monolith.normalized_pages([3, 1, 2]) == [1, 2, 3]
    with pytest.raises(DomainError):
        cad_monolith.normalized_pages([0, 1])
    with pytest.raises(DomainError):
        cad_monolith.normalized_pages([1, 1])
    ws, proj, rev, job_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    assert (
        cad_monolith.masks_storage_key(ws, proj, rev, job_id, 2, 7)
        == f"workspaces/{ws}/projects/{proj}/revisions/{rev}"
        f"/cad_monolith/{job_id}/attempt-2/p0007.json"
    )
    artifact_key = cad_service.artifact_storage_key(rev, job_id, 1, "monolith_pages.json")
    assert artifact_key == f"revisions/{rev}/cad/{job_id}/attempt-1/monolith_pages.json"


def test_normalize_sheet_kind_and_extraction_mode_for_real_generator_values() -> None:
    assert cad_monolith.normalize_sheet_kind("vertical") == "vertical"
    assert cad_monolith.normalize_sheet_kind("horizontal") == "horizontal"
    assert cad_monolith.normalize_sheet_kind("foundation") == "foundation"
    assert cad_monolith.normalize_sheet_kind("combined") == "combined"
    assert cad_monolith.normalize_sheet_kind(None) == "unknown"
    assert cad_monolith.normalize_sheet_kind("unexpected") == "unknown"

    assert cad_monolith.normalize_extraction_mode("hatch", "vertical") == "vector_hatch"
    assert cad_monolith.normalize_extraction_mode("legend", "vertical") == "vector_legend"
    assert cad_monolith.normalize_extraction_mode("vector_legend", "vertical") == "vector_legend"
    assert cad_monolith.normalize_extraction_mode("slab", "horizontal") == "vector_fill"
    assert cad_monolith.normalize_extraction_mode("fillzones", "vertical") == "vector_fill"
    assert cad_monolith.normalize_extraction_mode("combined", "vertical") == "vector_hatch"
    assert cad_monolith.normalize_extraction_mode("combined", "horizontal") == "vector_fill"
    assert (
        cad_monolith.normalize_extraction_mode("revit_raster_tiles", "vertical")
        == "revit_raster_tiles"
    )
    assert cad_monolith.normalize_extraction_mode(None, "vertical") == "vector_hatch"
    assert cad_monolith.normalize_extraction_mode(None, "foundation") == "vector_fill"


def test_verified_output_validates_contract_and_rejects_bad_files(tmp_path: Path) -> None:
    out_dir = tmp_path / "out"
    out_dir.mkdir()
    with pytest.raises(CadError):
        _verified_output(out_dir, None, "cad_monolith.v0.2")

    valid_doc: dict[str, Any] = {
        "schema": "cad_monolith.pages.v1",
        "generator_version": "cad_monolith.v0.2",
        "pages": [
            {
                "page": 1,
                "status": "ok",
                "sheet": {"kind": "vertical", "mode": "vector_hatch", "title": "План"},
                "elements": [],
                "totals": {},
                "diagnostics": {"page_size_pt": [100.0, 200.0], "rotation": 0},
            }
        ],
    }
    target = out_dir / "monolith_pages.json"
    target.write_text(json.dumps(valid_doc), encoding="utf-8")
    files, parsed = _verified_output(out_dir, [1], "cad_monolith.v0.2")
    assert len(files) == 1 and files[0]["name"] == "monolith_pages.json"
    assert len(parsed.pages) == 1 and parsed.pages[0].page == 1

    # Неверная версия / страницы вне задания / NUL / неверная схема.
    with pytest.raises(CadError):
        _verified_output(out_dir, [1], "cad_monolith.v9.9")
    with pytest.raises(CadError):
        _verified_output(out_dir, [2], "cad_monolith.v0.2")

    bad_nul = json.loads(json.dumps(valid_doc))
    bad_nul["pages"][0]["sheet"]["title"] = "План\u0000"
    target.write_text(json.dumps(bad_nul), encoding="utf-8")
    with pytest.raises(CadError):
        _verified_output(out_dir, None, "cad_monolith.v0.2")

    bad_schema = json.loads(json.dumps(valid_doc))
    bad_schema["schema"] = "cad_monolith.pages.v0"
    target.write_text(json.dumps(bad_schema), encoding="utf-8")
    with pytest.raises(CadError):
        _verified_output(out_dir, None, "cad_monolith.v0.2")

    dup_pages = json.loads(json.dumps(valid_doc))
    dup_pages["pages"].append(json.loads(json.dumps(valid_doc["pages"][0])))
    target.write_text(json.dumps(dup_pages), encoding="utf-8")
    with pytest.raises(CadError):
        _verified_output(out_dir, None, "cad_monolith.v0.2")


# ------------------------------------------------------------------ полный цикл


async def test_job_publishes_sheets_masks_and_preserves_approved_status(
    db_session: AsyncSession,
    build_api: Callable[..., AsyncClient],
    fake_storage: FakeObjectStorage,
    monolith_tools: Path,
    tmp_path: Path,
) -> None:
    settings = monolith_settings(monolith_tools, tmp_path)
    context = make_context()
    async with build_api(context, settings=settings) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
        base = _base_url(project_id, revision_id)

        empty = (await api.get(f"{base}/sheets")).json()
        assert empty["total_sheets"] == 0 and empty["latest_job"] is None

        first_post = await api.post(f"{base}/jobs", json={})
        assert first_post.status_code == 202, first_post.text
        job_id = first_post.json()["job_id"]

        # Идемпотентность без force: возвращается то же задание.
        second_post = await api.post(f"{base}/jobs", json={})
        assert second_post.status_code == 202
        assert second_post.json()["job_id"] == job_id

        queued = (await api.get(f"{base}/sheets")).json()
        assert queued["latest_job"]["job_id"] == job_id
        assert queued["latest_job"]["status"] == "queued"

        job = await _run_worker(db_session, fake_storage, settings, job_id)
        assert job.status is JobStatus.SUCCEEDED, (job.error_code, job.error_message)
        assert not any((tmp_path / "work").rglob("*")), "каталог попытки не удалён"
        args_info = json.loads((monolith_tools / "args.json").read_text())
        assert args_info["pages"] is None and args_info["out_is_dir"] is True

        result = cad_service.result_of(job)
        assert result["result_status"] == cad_monolith.RESULT_READY
        assert result["generator_version"] == "cad_monolith.v0.2"
        assert result["counts"] == {"pages": 2, "with_masks": 1, "elements": 2}
        assert "1" in result["polygons_sha256"]

        expected_mask_key = cad_monolith.masks_storage_key(
            context.tenant,
            uuid.UUID(project_id),
            uuid.UUID(revision_id),
            job.id,
            job.attempt,
            1,
        )
        assert expected_mask_key in fake_storage.objects

        read = (await api.get(f"{base}/sheets")).json()
        assert read["total_sheets"] == 2
        assert read["ready_count"] == 1
        assert read["review_count"] == 1
        assert read["approved_count"] == 0
        assert read["latest_job"]["job_id"] == job_id
        assert read["latest_job"]["status"] == "succeeded"

        p1, p2 = read["sheets"]
        assert p1["page_index"] == 1
        assert p1["sheet_kind"] == "vertical"
        assert p1["extraction_mode"] == "vector_hatch"
        assert p1["mask_status"] == "ready"
        assert p1["building_keys"] == ["k1", "k2"]
        assert p1["elevation_m"] == pytest.approx(3.3)
        assert p1["counts"] == {"wall": 1}
        assert p1["areas_m2"] == {"wall": 12.5}
        assert p1["has_masks"] is True

        assert p2["page_index"] == 2
        assert p2["mask_status"] == "needs_review"
        assert p2["has_masks"] is False

        masks = await api.get(f"{base}/sheets/1/masks")
        assert masks.status_code == 200, masks.text
        masks_body = masks.json()
        assert masks_body["page_index"] == 1
        assert masks_body["page_size_pt"] == [1190.55, 841.89]
        assert len(masks_body["elements"]) == 1
        assert masks_body["elements"][0]["element_class"] == "wall"

        # Утверждаем лист 1 и запускаем повторно с force=True: статус approved сохраняется.
        patched = await api.patch(f"{base}/sheets/1", json={"mask_status": "approved"})
        assert patched.status_code == 200
        assert patched.json()["mask_status"] == "approved"

        forced = await api.post(f"{base}/jobs", json={"force": True})
        assert forced.status_code == 202
        forced_job_id = forced.json()["job_id"]
        assert forced_job_id != job_id

        job2 = await _run_worker(db_session, fake_storage, settings, forced_job_id)
        assert job2.status is JobStatus.SUCCEEDED

        after_rerun = (await api.get(f"{base}/sheets")).json()
        assert after_rerun["approved_count"] == 1
        assert after_rerun["sheets"][0]["mask_status"] == "approved"
        assert after_rerun["latest_job"]["job_id"] == forced_job_id


async def test_subset_pages_and_request_validation(
    db_session: AsyncSession,
    build_api: Callable[..., AsyncClient],
    fake_storage: FakeObjectStorage,
    monolith_tools: Path,
    tmp_path: Path,
) -> None:
    settings = monolith_settings(monolith_tools, tmp_path)
    async with build_api(make_context(), settings=settings) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
        base = _base_url(project_id, revision_id)

        # Страницы 1-based: 0 недопустим.
        zero_resp = await api.post(f"{base}/jobs", json={"page_indexes": [0]})
        assert zero_resp.status_code == 422

        dup_resp = await api.post(f"{base}/jobs", json={"page_indexes": [1, 1]})
        assert dup_resp.status_code == 422

        ok_resp = await api.post(f"{base}/jobs", json={"page_indexes": [1]})
        assert ok_resp.status_code == 202
        job_id = ok_resp.json()["job_id"]

        job = await _run_worker(db_session, fake_storage, settings, job_id)
        assert job.status is JobStatus.SUCCEEDED
        assert json.loads((monolith_tools / "args.json").read_text())["pages"] == ["1"]

        read = (await api.get(f"{base}/sheets")).json()
        assert read["total_sheets"] == 1
        assert read["sheets"][0]["page_index"] == 1


async def test_feature_flag_and_tenant_isolation(
    build_api: Callable[..., AsyncClient],
    monolith_tools: Path,
    tmp_path: Path,
) -> None:
    settings_on = monolith_settings(monolith_tools, tmp_path, flag=True)
    settings_off = monolith_settings(monolith_tools, tmp_path, flag=False)
    owner = make_context()
    other = make_context()
    async with build_api(owner, settings=settings_on) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
    base = _base_url(project_id, revision_id)

    async with build_api(owner, settings=settings_off) as api_off:
        resp = await api_off.post(f"{base}/jobs", json={})
        assert resp.status_code == 403

    async with build_api(other, settings=settings_on) as api_other:
        resp = await api_other.post(f"{base}/jobs", json={})
        assert resp.status_code == 404


@pytest.mark.parametrize(
    "mode",
    ["fail", "bad_schema", "bad_version", "bad_page", "nul", "nan"],
)
async def test_generator_failure_and_contract_violations_fail_without_publishing(
    mode: str,
    db_session: AsyncSession,
    build_api: Callable[..., AsyncClient],
    fake_storage: FakeObjectStorage,
    monolith_tools: Path,
    tmp_path: Path,
) -> None:
    settings = monolith_settings(monolith_tools, tmp_path)
    _set_mode(monolith_tools, mode)
    async with build_api(make_context(), settings=settings) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
        base = _base_url(project_id, revision_id)
        pages = [1] if mode == "bad_page" else None
        resp = await api.post(f"{base}/jobs", json={"page_indexes": pages})
        assert resp.status_code == 202
        job_id = resp.json()["job_id"]

        job = await _run_worker(db_session, fake_storage, settings, job_id)
        assert job.status is JobStatus.FAILED
        assert job.error_code is not None
        if mode == "fail":
            assert "pdf has no sheets" in (job.error_message or "")

        count = await db_session.scalar(
            select(func.count())
            .select_from(CadMonolithSheet)
            .where(CadMonolithSheet.revision_id == uuid.UUID(revision_id))
        )
        assert count == 0


async def _seed_convert_scales(
    session: AsyncSession,
    storage: FakeObjectStorage,
    *,
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    revision_id: uuid.UUID,
    pages_views: dict[int, list[tuple[int, str, str, float]]],
) -> Job:
    """Создать успешное задание `cad_pdf_convert` с `scale.json` в хранилище.

    `pages_views`: `{page_index_0based: [(view_no, status, source, mm_per_pt), ...]}`.
    """
    convert_job = Job(
        id=uuid.uuid4(),
        workspace_id=workspace_id,
        project_id=project_id,
        job_type=JobType.CAD_PDF_CONVERT,
        status=JobStatus.SUCCEEDED,
        attempt=1,
        payload={},
    )
    artifacts: list[dict[str, Any]] = []
    pages_out: list[dict[str, Any]] = []
    for page_index, views in sorted(pages_views.items()):
        views_out: list[dict[str, Any]] = []
        for view_no, status, source, factor in views:
            name = f"{cad_service.view_folder(page_index, view_no)}/scale.json"
            key = cad_service.artifact_storage_key(revision_id, convert_job.id, 1, name)
            raw = json.dumps(
                {
                    "status": status,
                    "source": source,
                    "mm_per_pdf_point_fitted": factor,
                }
            ).encode("utf-8")
            await storage.put_bytes(key, raw, content_type="application/json")
            artifacts.append(
                {
                    "name": name,
                    "key": key,
                    "sha256": hashlib.sha256(raw).hexdigest(),
                    "size": len(raw),
                }
            )
            views_out.append({"view": view_no, "scale_status": status, "scale_source": source})
        pages_out.append({"index": page_index, "views": views_out})

    convert_job.payload = {
        "revision_id": str(revision_id),
        "params": {"pages": sorted(pages_views)},
        "cad_result": {
            "attempt": 1,
            "pages": pages_out,
            "artifacts": artifacts,
        },
    }
    session.add(convert_job)
    await session.commit()
    return convert_job


def test_confirmed_scale_factor_and_argv_scale_flags(monolith_tools: Path, tmp_path: Path) -> None:
    ok_chains = json.dumps(
        {
            "status": "dimension_checks_passed",
            "source": "dimension_chains",
            "mm_per_pdf_point_fitted": 35.3096,
        }
    ).encode("utf-8")
    ok_grid = json.dumps(
        {
            "status": "dimension_checks_passed",
            "source": "axis_grid",
            "mm_per_pdf_point_fitted": 70.5,
        }
    ).encode("utf-8")
    assert _confirmed_scale_factor(ok_chains) == pytest.approx(35.3096)
    assert _confirmed_scale_factor(ok_grid) == pytest.approx(70.5)
    for bad in (
        b"not json",
        json.dumps(
            {
                "status": "needs_review",
                "source": "dimension_chains",
                "mm_per_pdf_point_fitted": 35.3,
            }
        ).encode(),
        json.dumps(
            {
                "status": "dimension_checks_passed",
                "source": "printed_scale_only",
                "mm_per_pdf_point_fitted": 35.3,
            }
        ).encode(),
        json.dumps(
            {
                "status": "dimension_checks_passed",
                "source": "dimension_chains",
                "mm_per_pdf_point_fitted": True,
            }
        ).encode(),
        json.dumps(
            {
                "status": "dimension_checks_passed",
                "source": "dimension_chains",
                "mm_per_pdf_point_fitted": 0.0,
            }
        ).encode(),
    ):
        assert _confirmed_scale_factor(bad) is None

    settings = monolith_settings(monolith_tools, tmp_path)
    p1 = tmp_path / "p0001_scale.json"
    p3 = tmp_path / "p0003_scale.json"
    cmd = _argv(
        settings,
        source=tmp_path / "source.pdf",
        params=monolith_tools / "params" / "v1.json",
        out_dir=tmp_path / "out",
        pages=[1, 3],
        scale_files={3: p3, 1: p1},
    )
    assert ["--scale", f"1={p1}", "--scale", f"3={p3}"] == cmd[
        cmd.index("--scale") : cmd.index("--scale") + 4
    ]


@pytest.mark.parametrize("source", ["dimension_chains", "axis_grid"])
async def test_worker_passes_confirmed_scales_from_cad_pdf_convert(
    source: str,
    db_session: AsyncSession,
    build_api: Callable[..., AsyncClient],
    fake_storage: FakeObjectStorage,
    monolith_tools: Path,
    tmp_path: Path,
) -> None:
    settings = monolith_settings(monolith_tools, tmp_path)
    ctx = make_context()
    async with build_api(ctx, settings=settings) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
        await _seed_convert_scales(
            db_session,
            fake_storage,
            workspace_id=ctx.tenant,
            project_id=uuid.UUID(project_id),
            revision_id=uuid.UUID(revision_id),
            pages_views={0: [(1, "dimension_checks_passed", source, 35.3096)]},
        )
        base = _base_url(project_id, revision_id)
        resp = await api.post(f"{base}/jobs", json={"page_indexes": [1]})
        assert resp.status_code == 202
        job = await _run_worker(db_session, fake_storage, settings, resp.json()["job_id"])
        assert job.status is JobStatus.SUCCEEDED, (job.error_code, job.error_message)

        captured = json.loads((monolith_tools / "args.json").read_text(encoding="utf-8"))
        assert "1" in captured["scales"]
        assert captured["scales"]["1"]["source"] == source
        assert captured["scales"]["1"]["mm_per_pdf_point_fitted"] == pytest.approx(35.3096)


async def test_worker_skips_unconfirmed_and_diverging_scales(
    db_session: AsyncSession,
    build_api: Callable[..., AsyncClient],
    fake_storage: FakeObjectStorage,
    monolith_tools: Path,
    tmp_path: Path,
) -> None:
    settings = monolith_settings(monolith_tools, tmp_path)
    ctx = make_context()
    async with build_api(ctx, settings=settings) as api:
        project_id, revision_id = await _upload(api, BROKEN_PDF)
        await _seed_convert_scales(
            db_session,
            fake_storage,
            workspace_id=ctx.tenant,
            project_id=uuid.UUID(project_id),
            revision_id=uuid.UUID(revision_id),
            pages_views={
                0: [
                    (1, "dimension_checks_passed", "dimension_chains", 35.0),
                    (2, "dimension_checks_passed", "dimension_chains", 40.0),
                ],
                1: [(1, "needs_review", "dimension_chains", 35.3)],
            },
        )
        base = _base_url(project_id, revision_id)
        resp = await api.post(f"{base}/jobs", json={})
        assert resp.status_code == 202
        job = await _run_worker(db_session, fake_storage, settings, resp.json()["job_id"])
        assert job.status is JobStatus.SUCCEEDED, (job.error_code, job.error_message)

        captured = json.loads((monolith_tools / "args.json").read_text(encoding="utf-8"))
        assert captured["scales"] == {}
