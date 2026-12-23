"""КР13-16c: исходные байты проверяются до выбора привязки и слоёв."""

import hashlib
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.contracts.cad_monolith import CadMonolithSheetMasksRead
from app.core.workspace import DEV_WORKSPACE_ID
from app.domain import JobStatus, JobType
from app.errors import DomainError, ErrorCode
from app.models import Job, Project
from app.models.cad_monolith import CadMonolithSheet
from app.services import cad_monolith
from app.storage.base import ObjectNotFoundError, ObjectStat, ObjectStorage, StorageUnavailableError

RAW = (
    b'{"page_size_pt":[100,100],"elements":[{"id":"a","element_class":"column",'
    b'"polygons_pt":[[[[1,1],[9,1],[9,9],[1,9],[1,1]]]]}]}'
)
LAYERS = {
    "binding_sha256": (".binding.json", RAW.replace(b'"a"', b'"bound"')),
    "plan_reviews_sha256": (".review.json", b'{"stairs":[],"axes":[]}'),
    "opening_reviews_sha256": (
        ".openings.json",
        b'[{"kind":"symbol","ring_pt":[[1,1],[9,1],[9,9],[1,9],[1,1]],'
        b'"strong_sides":2,"witnesses":2}]',
    ),
}


class Case:
    def __init__(self) -> None:
        self.workspace, self.project, self.revision, self.jid = (uuid.uuid4() for _ in range(4))
        self.key = cad_monolith.masks_storage_key(
            self.workspace, self.project, self.revision, self.jid, 1, 1
        )
        self.sheet = CadMonolithSheet(
            workspace_id=self.workspace,
            project_id=self.project,
            revision_id=self.revision,
            page_index=1,
            sheet_kind="vertical",
            extraction_mode="vector_hatch",
            mask_status="ready",
            polygons_storage_key=self.key,
            counts={},
        )
        self.result: dict[str, object] = {
            "attempt": 1,
            "polygons_sha256": {"1": hashlib.sha256(RAW).hexdigest()},
        }
        self.job = Job(
            id=self.jid,
            workspace_id=self.workspace,
            project_id=self.project,
            job_type=JobType.CAD_MONOLITH,
            status=JobStatus.SUCCEEDED,
            attempt=1,
            payload={
                "revision_id": str(self.revision),
                "stage_mode": "auto_masks",
                "cad_result": self.result,
            },
        )
        self.latest: Job | None = self.job
        self.objects = {self.key: RAW}
        self.storage = MagicMock(spec=ObjectStorage)
        self.stat = AsyncMock(side_effect=self.head)
        self.storage.stat = self.stat
        self.storage.iter_stream.side_effect = self.stream

    def head(self, key: str) -> ObjectStat:
        if key not in self.objects:
            raise ObjectNotFoundError(key)
        return ObjectStat(key, len(self.objects[key]), None, None, {})

    async def stream(self, key: str) -> AsyncIterator[bytes]:
        yield self.objects[key]

    async def read(self, expected: uuid.UUID | None = None) -> CadMonolithSheetMasksRead:
        session = MagicMock(spec=AsyncSession)
        session.scalars.return_value = MagicMock()
        session.scalars.return_value.one_or_none.side_effect = [self.sheet, self.latest, self.job]
        return await cad_monolith.read_sheet_masks(
            session,
            self.storage,
            workspace_id=self.workspace,
            project_id=self.project,
            revision_id=self.revision,
            page_index=1,
            expected_publication=expected,
        )

    async def reject(self, expected: uuid.UUID | None = None) -> None:
        with pytest.raises(DomainError) as error:
            await self.read(expected)
        assert error.value.code == ErrorCode.CAD_RESULT_NOT_READY


@pytest.fixture
def case() -> Case:
    return Case()


@pytest.mark.parametrize("pinned", [False, True])
@pytest.mark.parametrize("mode", ["auto_masks", "mask_snapshot"])
async def test_bare(case: Case, pinned: bool, mode: str) -> None:
    case.job.payload["stage_mode"] = mode
    expected = case.jid if pinned else None
    await case.reject(uuid.uuid4())
    case.sheet.polygons_storage_key = case.key.replace("attempt-1", "attempt-2")
    await case.reject(expected)
    case.stat.assert_not_awaited()
    case.sheet.polygons_storage_key = case.key
    assert (await case.read(expected)).elements[0].id == "a"
    case.objects[case.key] = RAW.replace(b"[9,1]", b"[8,1]")
    await case.reject(expected)


@pytest.mark.parametrize(
    "mode", [None, "full", "axes_only", "calibrate_profile", "apply_profile", "ai_review"]
)
async def test_partial_or_early(case: Case, mode: str | None) -> None:
    if mode is None:
        del case.job.payload["stage_mode"]
    else:
        case.job.payload["stage_mode"] = mode
    await case.reject(case.jid)
    case.stat.assert_not_awaited()
    assert (await case.read()).elements[0].id == "a"
    case.objects[case.key] += b" "
    await case.reject()


async def test_bad_stage_or_missing_layer(case: Case) -> None:
    case.job.payload["stage_mode"] = []
    await case.reject()
    case.job.payload["stage_mode"] = "auto_masks"
    case.result["stage_mode"] = "full"
    await case.reject()
    case.result["stage_mode"] = "auto_masks"
    case.sheet.counts["shaft_review"] = 1
    await case.reject()
    case.stat.assert_not_awaited()


@pytest.mark.parametrize("field", list(LAYERS))
async def test_unlisted_legacy_layer(case: Case, field: str) -> None:
    suffix, data = LAYERS[field]
    case.objects[case.key + suffix] = data
    case.result[field] = {}
    await case.reject()
    case.storage.iter_stream.assert_called_once_with(case.key)
    assert case.stat.await_count <= 4


async def test_legacy_layer_absence_requires_not_found(case: Case) -> None:
    assert (await case.read()).elements[0].id == "a"
    assert case.stat.await_count == 4

    def unavailable(key: str) -> ObjectStat:
        if key.endswith(".review.json"):
            raise StorageUnavailableError("no response")
        return case.head(key)

    case.stat.side_effect = unavailable
    with pytest.raises(StorageUnavailableError):
        await case.read()


@pytest.mark.parametrize("mode", ["full", "axes_only", "mask_snapshot", "auto_masks"])
async def test_page_scope(case: Case, mode: str) -> None:
    case.job.payload["stage_mode"] = mode
    if mode != "auto_masks":
        case.job.payload["page_indexes"] = [2]
    case.result.update(page_indexes=[2], processed_pages=[1])
    await case.reject()
    case.stat.assert_not_awaited()
    if mode != "auto_masks":
        case.job.payload["page_indexes"] = [1]
    case.result["page_indexes"] = [1]
    assert (await case.read()).elements[0].id == "a"
    if mode == "auto_masks":
        case.job.payload["page_indexes"] = [1]
        await case.reject()


@pytest.mark.parametrize("field", ["page_indexes", "processed_pages", "axes_pages", "model_pages"])
@pytest.mark.parametrize("bad", [[True], [0], [-1], ["1"], [1, 1], "1", {"1": 1}])
async def test_invalid_page_collection(case: Case, field: str, bad: object) -> None:
    case.result[field] = bad
    await case.reject()
    case.stat.assert_not_awaited()


async def test_full_may_return_subset(case: Case) -> None:
    case.job.payload.update(stage_mode="full", page_indexes=[1, 2])
    case.result.update(page_indexes=[1, 2], processed_pages=[1])
    assert (await case.read()).elements[0].id == "a"
    case.result["page_indexes"] = [1, 3]
    await case.reject()


@pytest.mark.parametrize("field", list(LAYERS))
async def test_independent_layers(case: Case, field: str) -> None:
    suffix, data = LAYERS[field]
    key = case.key + suffix
    case.result[field] = {"1": hashlib.sha256(data).hexdigest()}
    if field == "opening_reviews_sha256":
        case.sheet.counts["shaft_review"] = 1
    case.objects[key] = data
    read = await case.read()
    assert read.elements[0].id == ("bound" if field == "binding_sha256" else "a")
    assert len(read.elements) == (2 if field == "opening_reviews_sha256" else 1)
    case.objects[key] += b" "
    await case.reject()
    case.objects[key] = data
    case.objects[case.key] += b" "
    case.stat.reset_mock()
    await case.reject()
    case.stat.assert_awaited_once_with(case.key)


@pytest.mark.parametrize("field", ["polygons_sha256", *LAYERS])
@pytest.mark.parametrize(
    "bad", [None, [], False, {"1": None}, {"1": []}, {"1": ""}, {"1": "x" * 64}]
)
async def test_bad_hash_metadata(case: Case, field: str, bad: object) -> None:
    case.result[field] = bad
    await case.reject()
    case.stat.assert_not_awaited()


async def test_no_proof(case: Case) -> None:
    case.latest = None
    await case.reject()
    case.latest = case.job
    bad: object
    for bad in (None, [], {}, {"attempt": 1}, {"attempt": 1, "polygons_sha256": {"2": "a" * 64}}):
        case.job.payload["cad_result"] = bad
        await case.reject()
    for attempt in (None, True, 1.0, "1", 2):
        case.job.payload["cad_result"] = {**case.result, "attempt": attempt}
        await case.reject(case.jid)
    case.stat.assert_not_awaited()


async def test_failed_refresh(case: Case) -> None:
    case.latest = Job(
        status=JobStatus.FAILED,
        payload={
            "revision_id": str(case.revision),
            "stage_mode": "auto_masks",
            "previous_job_id": str(case.jid),
        },
    )
    assert (await case.read(case.jid)).elements[0].id == "a"
    previous: object
    for previous in (None, [], "bad"):
        case.latest.payload["previous_job_id"] = previous
        await case.reject()


@pytest.mark.parametrize(
    "fields",
    [
        {"page_indexes": [1], "axes_pages": [2]},
        {"page_indexes": [1], "scaled_pages": [2]},
        {"model_pages": [], "line_view_pages": [1]},
        {"model_pages": [2], "line_view_pages": [1]},
        {"region_axis_pages": [2], "region_multi_grid_pages": [1]},
        {"region_axis_pages": [2], "region_supported_pages": [1]},
        {"region_supported_pages": [1], "axes_pages": []},
    ],
)
async def test_inconsistent_publisher_lists(case: Case, fields: dict[str, object]) -> None:
    case.result.update(fields)
    await case.reject()
    case.stat.assert_not_awaited()


async def test_optional_publisher_lists(case: Case) -> None:
    case.result.update(page_indexes=[1], axes_pages=[1], region_supported_pages=[1])
    assert (await case.read()).elements[0].id == "a"
    case.result.update(
        region_axis_pages=[1], region_multi_grid_pages=[1], region_supported_pages=[]
    )
    assert (await case.read()).elements[0].id == "a"
    case.job.payload["stage_mode"] = "full"
    case.result.update(
        page_indexes=[1, 2],
        processed_pages=[1],
        scaled_pages=[2],
        axes_pages=[],
        region_supported_pages=[1],
    )
    assert (await case.read()).elements[0].id == "a"


@pytest.mark.parametrize("tie", [True, False])
async def test_summary_and_latest_use_same_order(db_session: AsyncSession, tie: bool) -> None:
    project = Project(workspace_id=DEV_WORKSPACE_ID, name="КР")
    db_session.add(project)
    await db_session.flush()
    revision = uuid.uuid4()
    start = datetime.now(UTC)
    ids = sorted([uuid.uuid4(), uuid.uuid4()])
    for i, jid in enumerate(ids):
        db_session.add(
            Job(
                id=jid,
                workspace_id=project.workspace_id,
                project_id=project.id,
                job_type=JobType.CAD_MONOLITH,
                status=JobStatus.SUCCEEDED,
                attempt=1,
                created_at=start,
                finished_at=start + timedelta(seconds=2 if tie else 2 - i),
                payload={"revision_id": str(revision), "stage_mode": "auto_masks"},
            )
        )
    await db_session.flush()
    scope = {
        "workspace_id": project.workspace_id,
        "project_id": project.id,
        "revision_id": revision,
    }
    if tie:
        for read in (cad_monolith.latest_job, cad_monolith.list_revision_sheets):
            with pytest.raises(DomainError) as error:
                await read(db_session, **scope)
            assert error.value.code == ErrorCode.CAD_RESULT_NOT_READY
    else:
        latest = await cad_monolith.latest_job(db_session, **scope)
        summary = await cad_monolith.list_revision_sheets(db_session, **scope)
        assert latest and summary.latest_job
        assert summary.latest_job.job_id == summary.published_job_id == latest.id == ids[0]


async def test_partial_source_is_latest_for_page(db_session: AsyncSession) -> None:
    project = Project(workspace_id=DEV_WORKSPACE_ID, name="КР")
    db_session.add(project)
    await db_session.flush()
    revision = str(uuid.uuid4())
    start = datetime.now(UTC)

    def job(step: int, result: dict[str, object]) -> Job:
        return Job(
            workspace_id=project.workspace_id,
            project_id=project.id,
            job_type=JobType.CAD_MONOLITH,
            status=JobStatus.SUCCEEDED,
            attempt=1,
            finished_at=start + timedelta(seconds=step),
            payload={"revision_id": revision, "cad_result": {"attempt": 1, **result}},
        )

    first = job(1, {"polygons_sha256": {"1": hashlib.sha256(RAW).hexdigest()}})
    second = job(2, {"processed_pages": [2], "polygons_sha256": {"2": "a" * 64}})
    db_session.add_all([first, second])
    await db_session.flush()
    assert await cad_monolith._partial_sheet_source(db_session, second, 1) is first
    assert await cad_monolith._partial_sheet_source(db_session, second, 3) is None
    tied = job(1, {"processed_pages": [1], "polygons_sha256": {"1": "b" * 64}})
    tied.created_at = first.created_at
    db_session.add(tied)
    await db_session.flush()
    with pytest.raises(DomainError) as error:
        await cad_monolith._partial_sheet_source(db_session, second, 1)
    assert error.value.code == ErrorCode.CAD_RESULT_NOT_READY
    # Неполная публикация не разрешает откат на более старый SHA.
    incomplete = job(3, {"processed_pages": [1]})
    db_session.add(incomplete)
    await db_session.flush()
    assert await cad_monolith._partial_sheet_source(db_session, incomplete, 1) is None


async def test_retained_source_is_not_chosen_by_reference(case: Case) -> None:
    case.job.payload["stage_mode"] = "full"
    proof: dict[str, object] = {
        "job_id": str(case.jid),
        "attempt": 1,
        "sha256": hashlib.sha256(RAW).hexdigest(),
    }

    def axes() -> Job:
        return Job(
            id=uuid.uuid4(),
            workspace_id=case.workspace,
            project_id=case.project,
            job_type=JobType.CAD_MONOLITH,
            status=JobStatus.SUCCEEDED,
            attempt=1,
            payload={
                "revision_id": str(case.revision),
                "stage_mode": "axes_only",
                "cad_result": {
                    "stage_mode": "axes_only",
                    "attempt": 1,
                    "processed_pages": [1],
                    "axes_pages": [],
                    "polygons_sha256": {},
                    "retained_masks": {"1": proof.copy()},
                },
            },
        )

    async def resolve(*jobs: Job) -> Job | None:
        session = MagicMock(spec=AsyncSession)
        session.scalars.return_value = MagicMock()
        session.scalars.return_value.one_or_none.side_effect = [*jobs, None]
        return await cad_monolith._partial_sheet_source(session, jobs[0], 1)

    assert await resolve(axes(), axes(), case.job) is case.job
    assert await resolve(axes()) is None
    value: object
    for key, value in (("job_id", str(uuid.uuid4())), ("attempt", True), ("sha256", "0" * 64)):
        stage = axes()
        stage.payload["cad_result"]["retained_masks"]["1"][key] = value
        assert await resolve(stage, case.job) is None
    for key, value in (
        ("axes_pages", [1]),
        ("axes_pages", ["1"]),
        ("axes_pages", [True]),
        ("axes_pages", [2, 2]),
        ("axes_pages", [-1]),
        ("processed_pages", [1, False]),
        ("processed_pages", [1, 1]),
        ("page_indexes", [2]),
        ("region_axis_pages", ["1"]),
        ("region_axis_pages", [1]),
        ("region_supported_pages", [1]),
        ("region_multi_grid_pages", [1]),
        ("model_pages", [1]),
        ("line_view_pages", [1]),
        ("mask_layer_index_sha256", None),
        ("binding_sha256", {"1": "a" * 64}),
        ("polygons_sha256", {"1": "a" * 64}),
        ("attempt", 2),
        ("stage_mode", "full"),
    ):
        stage = axes()
        stage.payload["cad_result"][key] = value
        assert await resolve(stage, case.job) is None
    newer = axes()
    newer.payload["cad_result"] = case.result
    assert await resolve(axes(), newer, case.job) is None
