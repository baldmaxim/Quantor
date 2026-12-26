"""«Объёмы» на главной проекта (ADR-0067): свод по видам, хранение итога и признак устаревания.

Итог считается заданием `project_volumes` по запросу человека и хранится JSON в объектном
хранилище под ключом проекта: открытие главной ничего не считает. ВОР Заказчика здесь не читается.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Final, Literal

from pydantic import BaseModel, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.contracts.cad_constructions import CadConstructionKind
from app.contracts.project_volumes import (
    ProjectVolumeGroupRead,
    ProjectVolumeObjectRead,
    ProjectVolumesJobRead,
    ProjectVolumesRead,
    VolumeKind,
)
from app.contracts.vor_fill import (
    VorKindUnavailableRead,
    VorObjectRead,
    VorQuantityRead,
    VorQuantityUnit,
)
from app.domain import JobType
from app.models import (
    Document,
    DocumentRevision,
    Job,
    Project,
    ScaleCalibration,
    Sheet,
    SheetPassport,
)
from app.models.cad_construction import CadConstructionProps, CadSheetLevels
from app.models.cad_facade_view import CadFacadeView
from app.models.cad_finish_template import CadFinishTemplate
from app.models.cad_project_levels import CadProjectLevels, CadSlabHoleDecision
from app.models.cad_roof import CadRoofDecision, CadRoofTemplate
from app.models.cad_section_level import CadSectionLevel
from app.models.cad_site_pin import CadSitePin
from app.models.cad_underground import CadUndergroundObject, CadUndergroundPart
from app.models.cad_waterproofing import CadWaterproofingTemplate, CadWetRoomDecision
from app.models.cad_zone import CadZone
from app.models.doc_question import DocQuestionAnswer
from app.services import stored_report, vor_fill
from app.storage.base import ObjectStorage

# Версия сохранённого JSON: другая версия читается как «ещё не считали».
STORED_VERSION: Final = 1
# Задания CAD, результат которых входит в объёмы.
VOLUME_JOB_TYPES: Final = (JobType.CAD_PDF_CONVERT, JobType.CAD_WALLS, JobType.CAD_ZONES)

KIND_TITLES: Final[Mapping[VolumeKind, str]] = {
    "concrete": "Монолит",
    "masonry": "Кладка",
    "partition": "Каркасные перегородки",
    "door": "Двери",
    "finish": "Отделка МОП",
    "roof": "Кровля",
    "waterproofing": "Гидроизоляция помещений",
    "underground": "Гидроизоляция подземной части",
}
# Какие единицы вида складываются: только там, где единица означает одну величину. У монолита
# м² и м - разные вещи у стен, плит и перемычек; слои отделки и кровли лежат друг на друге;
# гидроизоляция по требованию, допущению и решению владельца - три разных итога.
SUM_UNITS: Final[Mapping[VolumeKind, tuple[VorQuantityUnit, ...]]] = {
    "concrete": ("m3",),
    "masonry": ("m3", "m2", "m"),
    "partition": ("m2", "m"),
    "door": ("pcs",),
    "finish": (),
    "roof": (),
    "waterproofing": (),
    "underground": (),
}
_CONSTRUCTION_KINDS: Final[tuple[VolumeKind, ...]] = ("concrete", "masonry", "partition")


class _Stored(BaseModel):
    version: Literal[1]
    volumes: ProjectVolumesRead
    # Счётчики `input_counts` на начало расчёта; в файлах прежней формы их нет.
    inputs: list[int] | None = None


def not_computed() -> ProjectVolumesRead:
    return ProjectVolumesRead(
        computed_at=None,
        stale=False,
        sheets_counted=0,
        groups=[],
        warnings=[],
        skipped_sheets=[],
    )


# --------------------------------------------------------------------------- свод


def _construction_kind(kind: CadConstructionKind | str) -> VolumeKind:
    if kind == "masonry":
        return "masonry"
    return "partition" if kind == "frame_partition" else "concrete"


def _volume_kind(obj: VorObjectRead) -> VolumeKind:
    if obj.kind == "construction":
        return _construction_kind(obj.group_key.split("|", 1)[0])
    return obj.kind


def _missing_reasons(sheets: Sequence[vor_fill.SheetObjects]) -> dict[VolumeKind, list[str]]:
    """Что с листов не вошло в величины вида (по всем листам, а не только по листу объекта)."""
    reasons: dict[VolumeKind, dict[str, None]] = {kind: {} for kind in _CONSTRUCTION_KINDS}
    no_size = "у части конструкций нет высоты или толщины"
    for sheet in sheets:
        missing = sheet.missing
        kinds = {_construction_kind(kind) for kind in missing.kinds}
        kinds |= {_construction_kind(group[0]) for group in missing.groups}
        # Без вида остаётся только плита: она не входит в список конструкций расчёта высот.
        if not kinds and (missing.height_count or missing.thickness_count):
            kinds.add("concrete")
        for kind in kinds:
            reasons[kind][no_size] = None
        if missing.lintel_count:
            reasons["concrete"]["есть перемычки без объёма"] = None
        if missing.infill_count:
            reasons["masonry"]["под окнами не задан материал"] = None
    return {kind: list(texts) for kind, texts in reasons.items()}


_OBJECT_REASONS: Final[Mapping[VolumeKind, str]] = {
    "concrete": "у части конструкций нет высоты или толщины",
    "masonry": "у части конструкций нет высоты или толщины",
    "partition": "у части конструкций нет высоты или толщины",
    "door": "часть величин не определена",
    "finish": "не определена площадь части зон",
    "roof": "часть кровли не принята, не посчитана, без состава или без объёма по уклону",
    "waterproofing": "часть мокрых помещений не проверена, не определена или без состава",
    "underground": "часть подземной гидроизоляции не проверена, не определена или без состава",
}
# Причины нет в сборке: лист о виде ничего не сказал.
_ABSENT_DEFAULTS: Final[Mapping[VolumeKind, str]] = {
    "roof": "участков кровли на листах нет",
    "waterproofing": "мокрые помещения на листах не посчитаны",
    "underground": "подземная часть не обведена",
}


def _absent_reason(
    kind: VolumeKind,
    *,
    sheets_count: int,
    missing: Mapping[VolumeKind, list[str]],
    unavailable: Sequence[VorKindUnavailableRead],
) -> str:
    if kind in _CONSTRUCTION_KINDS:
        if sheets_count == 0:
            return "нет листов с готовыми конструкциями"
        if missing.get(kind):
            return "; ".join(missing[kind])
        return "на листах таких конструкций не найдено"
    found = next((entry.reason for entry in unavailable if entry.kind == kind), None)
    return found or _ABSENT_DEFAULTS.get(kind, "на листах не найдено")


def build_volumes(
    *,
    computed_at: datetime,
    objects: Sequence[VorObjectRead],
    sheets: Sequence[vor_fill.SheetObjects],
    unavailable: Sequence[VorKindUnavailableRead],
    warnings: Sequence[str],
    skipped_sheets: Sequence[str],
) -> ProjectVolumesRead:
    """Объекты сверки по видам; суммы - только по `SUM_UNITS`."""
    missing = _missing_reasons(sheets)
    groups: list[ProjectVolumeGroupRead] = []
    for kind, title in KIND_TITLES.items():
        own = [obj for obj in objects if _volume_kind(obj) == kind]
        totals: list[VorQuantityRead] = []
        for unit in SUM_UNITS[kind]:
            values = [q.value for obj in own for q in obj.quantities if q.unit == unit]
            if total := round(sum(values), 4):
                totals.append(VorQuantityRead(unit=unit, value=total))
        reasons: dict[str, None] = {}
        if own:
            if any(obj.incomplete for obj in own):
                reasons[_OBJECT_REASONS[kind]] = None
            reasons.update(dict.fromkeys(missing.get(kind, [])))
        groups.append(
            ProjectVolumeGroupRead(
                kind=kind,
                title=title,
                quantities=totals,
                incomplete=bool(reasons),
                incomplete_reason="; ".join(reasons) or None,
                objects=[
                    ProjectVolumeObjectRead(
                        group_key=obj.group_key,
                        title=obj.title,
                        # 0 - это «нет такой величины» (длина плиты): не показывается.
                        quantities=[q for q in obj.quantities if q.value],
                        incomplete=obj.incomplete,
                        sources=obj.sources,
                        note=obj.note,
                    )
                    for obj in own
                ],
                unavailable=None
                if own
                else _absent_reason(
                    kind, sheets_count=len(sheets), missing=missing, unavailable=unavailable
                ),
            )
        )
    pages = {(s.source.revision_id, s.source.page_index) for s in sheets}
    pages |= {(s.revision_id, s.page_index) for obj in objects for s in obj.sources}
    return ProjectVolumesRead(
        computed_at=computed_at,
        stale=False,
        sheets_counted=len(pages),
        groups=groups,
        warnings=list(warnings),
        skipped_sheets=list(skipped_sheets),
    )


# --------------------------------------------------------------------------- хранение


def storage_key(project: Project) -> str:
    return f"workspaces/{project.workspace_id}/projects/{project.id}/volumes/latest.json"


async def save(
    storage: ObjectStorage,
    project: Project,
    volumes: ProjectVolumesRead,
    inputs: list[int] | None = None,
) -> None:
    stored = _Stored(version=STORED_VERSION, volumes=volumes, inputs=inputs)
    data = stored.model_dump_json(exclude={"volumes": {"job"}}).encode()
    await stored_report.write_json(
        storage, project, storage_key(project), data, filename="volumes.json"
    )


async def load(storage: ObjectStorage, project: Project) -> ProjectVolumesRead | None:
    """Последний сохранённый итог; нет, битый или другой версии - `None`."""
    stored = await _load_stored(storage, project)
    return None if stored is None else stored.volumes


async def _load_stored(storage: ObjectStorage, project: Project) -> _Stored | None:
    data = await stored_report.read_json(storage, storage_key(project))
    if data is None:
        return None
    try:
        return _Stored.model_validate_json(data)
    except ValidationError:
        return None


# --------------------------------------------------------------------------- задание


async def schedule(session: AsyncSession, *, project: Project) -> Job:
    """Ставит задание расчёта; уже есть активное - возвращает его (проект под блокировкой)."""
    return await stored_report.schedule(session, project=project, job_type=JobType.PROJECT_VOLUMES)


def _job_fields(job: Job) -> ProjectVolumesJobRead:
    return ProjectVolumesJobRead(job_id=job.id, status=job.status, error_message=job.error_message)


async def job_state(session: AsyncSession, project: Project) -> ProjectVolumesJobRead | None:
    """Последнее задание расчёта как есть, включая успешное; заданий не было - `None`."""
    job = await stored_report.latest_job(session, project, JobType.PROJECT_VOLUMES)
    return None if job is None else _job_fields(job)


async def view(
    session: AsyncSession, storage: ObjectStorage, project: Project
) -> ProjectVolumesRead:
    """Сохранённый итог с признаком устаревания и состоянием расчёта.

    Задание читается раньше итога: итог сохраняется до успеха задания, поэтому завершившееся
    между двумя чтениями задание не отдаст прежний итог без признака расчёта.
    """
    job = await stored_report.latest_job(session, project, JobType.PROJECT_VOLUMES)
    stored = await _load_stored(storage, project)
    if stored is None or stored.volumes.computed_at is None:
        volumes = not_computed()
    else:
        stale = await changed_after(session, project.id, stored.volumes.computed_at)
        stale = stale or await stored_report.counts_differ(
            session, _inputs(project.id), stored.inputs
        )
        volumes = stored.volumes.model_copy(update={"stale": stale})
    shown = stored_report.shown_job(job, volumes.computed_at)
    return volumes.model_copy(update={"job": None if shown is None else _job_fields(shown)})


# --------------------------------------------------------------------------- устаревание


current_moment = stored_report.current_moment


def _inputs(project_id: uuid.UUID) -> list[stored_report.Input]:
    """Входы объёмов, кроме заданий CAD: столбец отметки и условие «строки этого проекта».

    Из одного списка берутся и последняя отметка (`changed_after`), и число отметок
    (`input_counts`). Порядок важен: по нему сравниваются сохранённые счётчики.
    """
    revisions = (
        select(DocumentRevision.id)
        .join(Document, Document.id == DocumentRevision.document_id)
        .where(Document.project_id == project_id)
    )
    sheet_ids = select(Sheet.id).where(Sheet.revision_id.in_(revisions))
    return [
        # Калибровка меняет площади зон (отделку) без задания CAD.
        (ScaleCalibration.created_at, ScaleCalibration.sheet_id.in_(sheet_ids)),
        (Document.updated_at, Document.project_id == project_id),
        (SheetPassport.updated_at, SheetPassport.project_id == project_id),
        (CadZone.updated_at, CadZone.project_id == project_id),
        (CadFinishTemplate.updated_at, CadFinishTemplate.project_id == project_id),
        (CadRoofTemplate.updated_at, CadRoofTemplate.project_id == project_id),
        (CadRoofDecision.updated_at, CadRoofDecision.project_id == project_id),
        (CadWaterproofingTemplate.updated_at, CadWaterproofingTemplate.project_id == project_id),
        (CadWetRoomDecision.updated_at, CadWetRoomDecision.project_id == project_id),
        (CadUndergroundPart.updated_at, CadUndergroundPart.project_id == project_id),
        (CadUndergroundObject.updated_at, CadUndergroundObject.project_id == project_id),
        (CadProjectLevels.updated_at, CadProjectLevels.project_id == project_id),
        (CadSlabHoleDecision.updated_at, CadSlabHoleDecision.project_id == project_id),
        (CadSectionLevel.decided_at, CadSectionLevel.project_id == project_id),
        (CadFacadeView.decided_at, CadFacadeView.project_id == project_id),
        (CadSitePin.created_at, CadSitePin.project_id == project_id),
        (DocQuestionAnswer.confirmed_at, DocQuestionAnswer.project_id == project_id),
        (CadConstructionProps.updated_at, CadConstructionProps.revision_id.in_(revisions)),
        (CadSheetLevels.updated_at, CadSheetLevels.revision_id.in_(revisions)),
    ]


async def changed_after(session: AsyncSession, project_id: uuid.UUID, moment: datetime) -> bool:
    """После `moment` успешно завершилось задание CAD или менялись решения, влияющие на объёмы.

    Здесь только отметки времени. Удаление строки (зоны, шаблона, привязки, ответа, решения по
    участку кровли или помещению, участка подземной части) и снятие решения, стирающее
    `decided_at` или `confirmed_at`, отметки не оставляют - их ловит сравнение `input_counts`.
    Не ловится возврат прежней калибровки действующей, а у итога без сохранённых счётчиков -
    и удаления. Одобрение видов и трасс (`cad_decisions`) на количества не влияет и не
    учитывается.
    """
    return await stored_report.changed_after(
        session,
        project_id,
        moment,
        inputs=_inputs(project_id),
        jobs=Job.job_type.in_(VOLUME_JOB_TYPES),
    )


async def input_counts(session: AsyncSession, project_id: uuid.UUID) -> list[int]:
    """Число непустых отметок по каждой записи `_inputs`, в её порядке."""
    return await stored_report.input_counts(session, _inputs(project_id))
