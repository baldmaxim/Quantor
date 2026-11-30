"""Кросс-листовая и кросс-проектная память ИИ-обводки CAD (ADR-0056).

`CadStyleMemory` хранит подтверждённые классы подписей штриховки внутри пространства:
при совпадении сигнатуры на новом листе движок перестраивает лист без повторного вызова роли
`style`. `CadReviewMemory` хранит уроки из замечаний правщика для подсказки в следующих прогонах
строго внутри одного `workspace_id`.
"""

from __future__ import annotations

import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects import postgresql as pg
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.models.mixins import TimestampMixin, uuid_pk


class CadStyleMemory(TimestampMixin, Base):
    __tablename__ = "cad_style_memory"

    id: Mapped[uuid.UUID] = uuid_pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        pg.UUID(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    project_id: Mapped[uuid.UUID] = mapped_column(pg.UUID(as_uuid=True), nullable=False)
    signature_key: Mapped[str] = mapped_column(Text, nullable=False)
    class_name: Mapped[str] = mapped_column(Text, nullable=False)
    hatch_class_json: Mapped[dict[str, object]] = mapped_column(pg.JSONB, nullable=False)
    confirmations: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default="1", default=1
    )
    verified: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default="false", default=False
    )
    source_job_id: Mapped[uuid.UUID | None] = mapped_column(
        pg.UUID(as_uuid=True), ForeignKey("jobs.id", ondelete="SET NULL"), nullable=True
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["project_id", "workspace_id"],
            ["projects.id", "projects.workspace_id"],
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "workspace_id",
            "project_id",
            "signature_key",
            name="uq_cad_style_memory_ws_proj_sig",
        ),
        Index("ix_cad_style_memory_ws_sig", "workspace_id", "signature_key"),
        CheckConstraint(
            "class_name in ('masonry', 'monolith', 'ignore')",
            name="class_name_known",
        ),
    )


class CadReviewMemory(TimestampMixin, Base):
    __tablename__ = "cad_review_memory"

    id: Mapped[uuid.UUID] = uuid_pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        pg.UUID(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    project_id: Mapped[uuid.UUID | None] = mapped_column(pg.UUID(as_uuid=True), nullable=True)
    remark_type: Mapped[str] = mapped_column(Text, nullable=False)
    lesson_key: Mapped[str] = mapped_column(Text, nullable=False)
    lesson_text: Mapped[str] = mapped_column(Text, nullable=False)
    outcome: Mapped[str] = mapped_column(Text, nullable=False)
    occurrences: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1", default=1)
    source_remark_id: Mapped[uuid.UUID | None] = mapped_column(
        pg.UUID(as_uuid=True), ForeignKey("cad_remarks.id", ondelete="SET NULL"), nullable=True
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["project_id", "workspace_id"],
            ["projects.id", "projects.workspace_id"],
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "workspace_id",
            "lesson_key",
            name="uq_cad_review_memory_ws_key",
        ),
        Index("ix_cad_review_memory_ws_proj", "workspace_id", "project_id"),
        CheckConstraint(
            "outcome in ('confirmed', 'rejected')",
            name="outcome_known",
        ),
    )
