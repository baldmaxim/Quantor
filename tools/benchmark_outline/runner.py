"""Прогон набора листов: set.json -> результаты по листам и сводка.

set.json (вне git) — список объектов (или {"sheets": [...]}) с полями:
id; rows_json — выгрузка строк jobs (JSON-список); artifacts_dir — каталог
<job_id>/attempt-N/views/pNNN_vMM/{walls,scale}.json; reference_walls — эталонный walls.json
(необязательно); root_job_id — корневой convert, id или префикс (необязательно; по умолчанию —
последний корень). Относительные пути считаются от каталога set.json.
"""

from dataclasses import dataclass
from pathlib import Path

from .artifacts import find_artifact, load_scale
from .chain import build_chain, pages_of, parse_jobs, pick_final_walls, select_root, summarize_chain
from .compare import DEFAULT_DOOR_TOL_MM, DEFAULT_GRID_MM, compare_walls
from .jsonx import JsonObject, arr, load_json, obj, text
from .models import SheetResult
from .walls_metrics import compute_metrics

SCHEMA = "quantor.benchmark_outline.v1"
TARGET_COST_USD = 1.5
TARGET_MINUTES = 5.0


@dataclass(frozen=True)
class SheetSpec:
    id: str
    rows_json: Path
    artifacts_dir: Path
    reference_walls: Path | None
    root_job_id: str | None


@dataclass(frozen=True)
class Targets:
    cost_usd: float
    minutes: float


@dataclass(frozen=True)
class Summary:
    sheets: int
    with_chain: int
    mean_cost_usd: float | None
    mean_minutes: float | None
    within_cost: int
    within_minutes: int
    with_reference: int


@dataclass(frozen=True)
class SetResult:
    schema: str
    targets: Targets
    summary: Summary
    sheets: list[SheetResult]


def load_set(path: Path) -> list[SheetSpec]:
    data = load_json(path)
    items = arr(obj(data).get("sheets")) if isinstance(data, dict) else arr(data)
    base = path.parent
    specs: list[SheetSpec] = []
    for raw in items:
        item = obj(raw)
        sheet_id, rows, art = (text(item.get(k)) for k in ("id", "rows_json", "artifacts_dir"))
        if not sheet_id or not rows or not art:
            raise ValueError(f"{path}: у листа обязательны id, rows_json, artifacts_dir")
        ref = text(item.get("reference_walls"))
        specs.append(
            SheetSpec(
                id=sheet_id,
                rows_json=base / rows,
                artifacts_dir=base / art,
                reference_walls=base / ref if ref else None,
                root_job_id=text(item.get("root_job_id")),
            )
        )
    if len({s.id for s in specs}) != len(specs):
        raise ValueError(f"{path}: id листов повторяются")
    return specs


def _walls(path: Path) -> JsonObject:
    return obj(load_json(path))


def run_sheet(
    spec: SheetSpec,
    grid_mm: float = DEFAULT_GRID_MM,
    door_tol_mm: float = DEFAULT_DOOR_TOL_MM,
) -> SheetResult:
    jobs = parse_jobs(load_json(spec.rows_json))
    root = select_root(jobs, spec.root_job_id)
    chain = build_chain(jobs, root)
    pages = sorted(pages_of(root))
    page = pages[0] if pages else None
    notes: list[str] = []

    def walls_path(job_id: str) -> Path | None:
        return find_artifact(spec.artifacts_dir, job_id, "walls.json", page)

    final = pick_final_walls(chain, lambda job_id: walls_path(job_id) is not None)
    if final is None:
        notes.append("в цепочке нет успешного cad_walls с walls.json")
    scale = load_scale(
        find_artifact(spec.artifacts_dir, root.id, "scale.json", page),
        root.payload,
        final.payload if final else None,
    )
    chain_result = summarize_chain(root, chain, final, scale)
    metrics = comparison = None
    final_path = walls_path(final.id) if final else None
    if final_path is not None:
        walls = _walls(final_path)
        metrics = compute_metrics(walls)
        if spec.reference_walls is not None:
            comparison = compare_walls(walls, _walls(spec.reference_walls), grid_mm, door_tol_mm)
    return SheetResult(spec.id, chain_result, metrics, comparison, notes)


def summarize(sheets: list[SheetResult]) -> Summary:
    chains = [s.chain for s in sheets if s.chain is not None]
    return Summary(
        sheets=len(sheets),
        with_chain=len(chains),
        mean_cost_usd=round(sum(c.cost_usd for c in chains) / len(chains), 4) if chains else None,
        mean_minutes=round(sum(c.minutes for c in chains) / len(chains), 3) if chains else None,
        within_cost=sum(1 for c in chains if c.cost_usd <= TARGET_COST_USD),
        within_minutes=sum(1 for c in chains if c.minutes <= TARGET_MINUTES),
        with_reference=sum(1 for s in sheets if s.comparison is not None),
    )


def run_set(
    specs: list[SheetSpec],
    grid_mm: float = DEFAULT_GRID_MM,
    door_tol_mm: float = DEFAULT_DOOR_TOL_MM,
) -> SetResult:
    sheets = [run_sheet(s, grid_mm, door_tol_mm) for s in specs]
    return SetResult(SCHEMA, Targets(TARGET_COST_USD, TARGET_MINUTES), summarize(sheets), sheets)
