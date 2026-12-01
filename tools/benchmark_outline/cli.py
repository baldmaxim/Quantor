import argparse
import sys
from pathlib import Path

from .compare import DEFAULT_GRID_MM
from .compare_doors import DEFAULT_DOOR_TOL_MM
from .jsonx import dump_json
from .report import render_report
from .runner import load_set, run_set


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="benchmark_outline",
        description="Офлайн-бенчмарк обводки CAD. Через pnpm относительные пути считаются от"
        " apps/api: передавайте абсолютные.",
    )
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run", help="прогнать набор листов: metrics.json и report.md")
    run.add_argument("--set", required=True, type=Path, dest="set_path", help="set.json (вне git)")
    run.add_argument("--out", required=True, type=Path, help="каталог результатов")
    run.add_argument("--grid-mm", type=float, default=DEFAULT_GRID_MM, help="шаг сетки IoU, мм")
    run.add_argument(
        "--door-tol-mm", type=float, default=DEFAULT_DOOR_TOL_MM, help="допуск центров дверей, мм"
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    try:
        result = run_set(load_set(args.set_path), args.grid_mm, args.door_tol_mm)
    except (OSError, ValueError) as error:
        print(f"ошибка: {error}", file=sys.stderr)
        return 2
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "metrics.json").write_text(dump_json(result), encoding="utf-8", newline="\n")
    (args.out / "report.md").write_text(render_report(result), encoding="utf-8", newline="\n")
    print(f"листов: {result.summary.sheets}; результаты: {args.out}")
    return 0
