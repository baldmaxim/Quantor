"""Источник масштаба axis_grid в совмещении планов

Revision ID: 0057_axis_grid_scale_source
Revises: 0056_cad_ai_memory
Create Date: 2026-12-02

ADR-0057: движок CAD может подобрать масштаб по сетке координационных осей
(`scale.json: source = axis_grid`, статус `dimension_checks_passed`). Ограничение
`ck_plan_alignments_scale_source_known` принимает значение `axis_grid`.
Откат переводит такие строки в `dimension_chains` и возвращает прежнее ограничение.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0057_axis_grid_scale_source"
down_revision: str | None = "0056_cad_ai_memory"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "plan_alignments"
_CHECK = "scale_source_known"
_OLD = "scale_source is null or scale_source in ('calibration', 'dimension_chains')"
_NEW = "scale_source is null or scale_source in ('calibration', 'dimension_chains', 'axis_grid')"


def _ck() -> str:
    return op.f(f"ck_{_TABLE}_{_CHECK}")


def upgrade() -> None:
    op.drop_constraint(_ck(), _TABLE, type_="check")
    op.create_check_constraint(_ck(), _TABLE, _NEW)


def downgrade() -> None:
    op.drop_constraint(_ck(), _TABLE, type_="check")
    op.execute(
        "UPDATE plan_alignments SET scale_source = 'dimension_chains' "
        "WHERE scale_source = 'axis_grid'"
    )
    op.create_check_constraint(_ck(), _TABLE, _OLD)
