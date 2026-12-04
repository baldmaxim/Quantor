"""Полистовой статус конструктива КР и масок монолита: cad_monolith_sheets

Revision ID: 0058_cad_monolith_sheets
Revises: 0057_axis_grid_scale_source
Create Date: 2026-12-04

Хранит полистовой статус распознавания монолита КР, агрегированные счётчики,
площади и ключ JSON-артефакта с полигонами масок в объектном хранилище (ADR-0002).
Откат удаляет таблицу `cad_monolith_sheets`.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0058_cad_monolith_sheets"
down_revision: str | None = "0057_axis_grid_scale_source"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "cad_monolith_sheets",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("revision_id", sa.Uuid(), nullable=False),
        sa.Column("page_index", sa.Integer(), nullable=False),
        sa.Column("sheet_kind", sa.String(length=32), nullable=False),
        sa.Column("extraction_mode", sa.String(length=32), nullable=False),
        sa.Column(
            "mask_status",
            sa.String(length=32),
            server_default=sa.text("'ready'"),
            nullable=False,
        ),
        sa.Column(
            "building_keys",
            postgresql.JSONB(),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("title", sa.String(length=500), nullable=True),
        sa.Column("elevation_m", sa.Float(), nullable=True),
        sa.Column(
            "counts",
            postgresql.JSONB(),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "areas_m2",
            postgresql.JSONB(),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("polygons_storage_key", sa.String(length=512), nullable=True),
        sa.Column(
            "qa_notes",
            postgresql.JSONB(),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "page_index >= 1",
            name=op.f("ck_cad_monolith_sheets_page_index_positive"),
        ),
        sa.CheckConstraint(
            "sheet_kind in ('vertical', 'horizontal', 'foundation', 'combined', 'unknown')",
            name=op.f("ck_cad_monolith_sheets_sheet_kind_known"),
        ),
        sa.CheckConstraint(
            "extraction_mode in "
            "('vector_hatch', 'vector_legend', 'vector_fill', 'revit_raster_tiles')",
            name=op.f("ck_cad_monolith_sheets_extraction_mode_known"),
        ),
        sa.CheckConstraint(
            "mask_status in ('pending', 'ready', 'needs_review', 'approved', 'failed')",
            name=op.f("ck_cad_monolith_sheets_mask_status_known"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(building_keys) = 'array'",
            name=op.f("ck_cad_monolith_sheets_building_keys_is_array"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(counts) = 'object'",
            name=op.f("ck_cad_monolith_sheets_counts_is_object"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(areas_m2) = 'object'",
            name=op.f("ck_cad_monolith_sheets_areas_m2_is_object"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(qa_notes) = 'array'",
            name=op.f("ck_cad_monolith_sheets_qa_notes_is_array"),
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
            name=op.f("fk_cad_monolith_sheets_workspace_id_workspaces"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_cad_monolith_sheets_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["revision_id"],
            ["document_revisions.id"],
            name=op.f("fk_cad_monolith_sheets_revision_id_document_revisions"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_cad_monolith_sheets")),
        sa.UniqueConstraint(
            "revision_id",
            "page_index",
            name="uq_cad_monolith_sheets_revision_page",
        ),
    )
    op.create_index(
        op.f("ix_cad_monolith_sheets_created_at"),
        "cad_monolith_sheets",
        ["created_at"],
    )
    op.create_index(
        op.f("ix_cad_monolith_sheets_workspace_id"),
        "cad_monolith_sheets",
        ["workspace_id"],
    )
    op.create_index(
        "ix_cad_monolith_sheets_revision_page",
        "cad_monolith_sheets",
        ["revision_id", "page_index"],
    )


def downgrade() -> None:
    op.drop_table("cad_monolith_sheets")
