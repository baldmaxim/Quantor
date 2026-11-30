"""Кросс-листовая и кросс-проектная память ИИ-обводки: cad_style_memory и cad_review_memory

Revision ID: 0056_cad_ai_memory
Revises: 0055_ai_coordination_role
Create Date: 2026-11-30

Таблицы памяти в рамках пространства (`workspace_id`, ADR-0056):
- `cad_style_memory`: запомненные классы штриховок по канонической сигнатуре;
- `cad_review_memory`: уроки из замечаний правщика для последующих прогонов.
Откат удаляет обе таблицы.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0056_cad_ai_memory"
down_revision: str | None = "0055_ai_coordination_role"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "cad_style_memory",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("signature_key", sa.Text(), nullable=False),
        sa.Column("class_name", sa.Text(), nullable=False),
        sa.Column("hatch_class_json", postgresql.JSONB(), nullable=False),
        sa.Column("confirmations", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("verified", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("source_job_id", sa.Uuid(), nullable=True),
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
            "class_name in ('masonry', 'monolith', 'ignore')",
            name=op.f("ck_cad_style_memory_class_name_known"),
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
            name=op.f("fk_cad_style_memory_workspace_id_workspaces"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id", "workspace_id"],
            ["projects.id", "projects.workspace_id"],
            name=op.f("fk_cad_style_memory_project_id_workspace_id_projects"),
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["source_job_id"],
            ["jobs.id"],
            name=op.f("fk_cad_style_memory_source_job_id_jobs"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_cad_style_memory")),
        sa.UniqueConstraint(
            "workspace_id",
            "project_id",
            "signature_key",
            name="uq_cad_style_memory_ws_proj_sig",
        ),
    )
    op.create_index(op.f("ix_cad_style_memory_created_at"), "cad_style_memory", ["created_at"])
    op.create_index(
        "ix_cad_style_memory_ws_sig", "cad_style_memory", ["workspace_id", "signature_key"]
    )

    op.create_table(
        "cad_review_memory",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=True),
        sa.Column("remark_type", sa.Text(), nullable=False),
        sa.Column("lesson_key", sa.Text(), nullable=False),
        sa.Column("lesson_text", sa.Text(), nullable=False),
        sa.Column("outcome", sa.Text(), nullable=False),
        sa.Column("occurrences", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("source_remark_id", sa.Uuid(), nullable=True),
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
            "outcome in ('confirmed', 'rejected')",
            name=op.f("ck_cad_review_memory_outcome_known"),
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
            name=op.f("fk_cad_review_memory_workspace_id_workspaces"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id", "workspace_id"],
            ["projects.id", "projects.workspace_id"],
            name=op.f("fk_cad_review_memory_project_id_workspace_id_projects"),
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["source_remark_id"],
            ["cad_remarks.id"],
            name=op.f("fk_cad_review_memory_source_remark_id_cad_remarks"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_cad_review_memory")),
        sa.UniqueConstraint(
            "workspace_id",
            "lesson_key",
            name="uq_cad_review_memory_ws_key",
        ),
    )
    op.create_index(op.f("ix_cad_review_memory_created_at"), "cad_review_memory", ["created_at"])
    op.create_index(
        "ix_cad_review_memory_ws_proj", "cad_review_memory", ["workspace_id", "project_id"]
    )


def downgrade() -> None:
    op.drop_table("cad_review_memory")
    op.drop_table("cad_style_memory")
