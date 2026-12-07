"""Тело задания `cad_monolith`: исходный PDF ревизии -> run_monolith.py -> маски (ADR-0002).

CLI не импортируется: он работает подпроцессом интерпретатора движка (`-I`, пустое окружение,
новая группа процессов, пределы времени и памяти):

    <python> -I run_monolith.py --pdf <source.pdf> [--pages N1 N2 ...] \
        --params <v1.json> --out <out_dir>

Номера страниц `--pages` — 1-based (`>= 1`). Выходной файл: `<out_dir>/monolith_pages.json`
(схема `cad_monolith.pages.v1`). Код выхода 2 — ошибка входа, причина JSON `{"code", "message"}`
в stderr. Параметры и версия — пин генератора `cad_monolith` из `pins.json`.

Результат публикуется после сверки контракта и под блокировкой строки задания: артефакт
`monolith_pages.json`, полистовые маски в ObjectStorage и upsert строк `cad_monolith_sheets`.
"""

from __future__ import annotations

import asyncio
import json
import shutil
import tempfile
import uuid
from pathlib import Path
from typing import Any

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.cad_worker.handler import (
    CadError,
    _discard,
    _download,
    _fail,
    _run_while_owned,
    _sha256,
    _still_owned,
    _upload,
)
from app.cad_worker.mep_handler import _generator_failure, _read_json_file
from app.contracts.cad_monolith import MONOLITH_PAGES_SCHEMA, MonolithPagesFile
from app.core.config import Settings
from app.core.logging import get_logger
from app.domain import JobType
from app.errors import DomainError, ErrorCode
from app.models import DocumentRevision, Job
from app.services import cad as cad_service
from app.services import cad_monolith, cad_progress
from app.services import jobs as jobs_service
from app.storage.base import ObjectStorage, StorageUnavailableError

log = get_logger(__name__)


def _requested_pages(job: Job) -> list[int] | None:
    """Страницы из задания (1-based): `None` — все; иное — список уникальных int >= 1."""
    raw = job.payload.get("page_indexes")
    if raw is None:
        return None
    if (
        not isinstance(raw, list)
        or not raw
        or not all(type(item) is int and item >= 1 for item in raw)
        or len(set(raw)) != len(raw)
    ):
        raise CadError(ErrorCode.CAD_PARAMS_INVALID, "страницы монолита заданы неверно")
    return [int(item) for item in raw]


def _argv(
    settings: Settings, *, source: Path, params: Path, out_dir: Path, pages: list[int] | None
) -> list[str]:
    python, runner = settings.cad_engine_python.strip(), cad_monolith.runner_path(settings)
    if not python or runner is None or not (Path(python).is_file() and runner.is_file()):
        raise CadError(ErrorCode.CAD_ENGINE_UNAVAILABLE, "генератор монолита не настроен")
    return [
        python,
        "-I",
        str(runner),
        "--pdf",
        str(source),
        *(["--pages", *(str(index) for index in pages)] if pages else []),
        "--params",
        str(params),
        "--out",
        str(out_dir),
    ]


def _has_nul(value: object) -> bool:
    """Символ `\\u0000` в любой строке (в том числе в ключах) — PostgreSQL его не принимает."""
    if isinstance(value, str):
        return "\x00" in value
    if isinstance(value, list):
        return any(_has_nul(item) for item in value)
    if isinstance(value, dict):
        return any(_has_nul(key) or _has_nul(item) for key, item in value.items())
    return False


def _verified_output(
    out_dir: Path, pages: list[int] | None, generator_version: object
) -> tuple[list[dict[str, Any]], MonolithPagesFile]:
    """Проверка `<out_dir>/monolith_pages.json`: путь, размер, схема, версия, страницы."""
    path = out_dir / cad_monolith.MONOLITH_PAGES_JSON
    if path.is_symlink() or not path.is_file():
        raise CadError(ErrorCode.CAD_ENGINE_FAILED, "CLI не создал monolith_pages.json")
    if not path.resolve().is_relative_to(out_dir.resolve()):
        raise CadError(ErrorCode.CAD_ENGINE_FAILED, "CLI выдал файл вне контракта")
    if path.stat().st_size > cad_service.MAX_JSON_ARTIFACT_BYTES:
        raise CadError(
            ErrorCode.CAD_ENGINE_FAILED, "monolith_pages.json больше допустимого размера"
        )
    raw = _read_json_file(path)
    if raw.get("schema") != MONOLITH_PAGES_SCHEMA or _has_nul(raw):
        raise CadError(ErrorCode.CAD_ENGINE_FAILED, "monolith_pages.json вне контракта")
    try:
        document = MonolithPagesFile.model_validate(raw)
    except ValidationError as error:
        raise CadError(ErrorCode.CAD_ENGINE_FAILED, "monolith_pages.json вне контракта") from error
    if document.generator_version != generator_version:
        raise CadError(
            ErrorCode.CAD_ENGINE_FAILED, "monolith_pages.json выдан другой версией генератора"
        )
    seen_pages: set[int] = set()
    for item in document.pages:
        if item.page in seen_pages:
            raise CadError(
                ErrorCode.CAD_ENGINE_FAILED,
                "monolith_pages.json содержит повторяющиеся страницы",
            )
        seen_pages.add(item.page)
    if pages is not None and any(item.page not in pages for item in document.pages):
        raise CadError(
            ErrorCode.CAD_ENGINE_FAILED, "monolith_pages.json содержит страницы вне задания"
        )
    return [{"name": path.name, "sha256": _sha256(path), "size": path.stat().st_size}], document


async def execute_cad_monolith(
    session: AsyncSession, job: Job, storage: ObjectStorage, settings: Settings
) -> Job:
    revision_id = job.payload.get("revision_id")
    revision = (
        await session.get(DocumentRevision, uuid.UUID(revision_id))
        if isinstance(revision_id, str)
        else None
    )
    if revision is None or job.workspace_id is None or job.project_id is None:
        return await _fail(session, job, CadError(ErrorCode.CAD_PARAMS_INVALID, "нет ревизии"))
    workspace_id, project_id = job.workspace_id, job.project_id

    owner, attempt = job.worker_id, job.attempt
    await jobs_service.start(session, job=job, stage=JobType.CAD_MONOLITH.value)
    job.payload = cad_progress.begin_attempt(job.payload, attempt, cad_progress.now())
    await session.commit()

    attempt_dir: Path | None = None
    artifacts: list[dict[str, Any]] = []
    try:
        pages = _requested_pages(job)
        work_root = Path(settings.cad_work_root or Path(tempfile.gettempdir()) / "quantor-cad")
        await asyncio.to_thread(work_root.mkdir, parents=True, exist_ok=True, mode=0o700)
        attempt_dir = Path(tempfile.mkdtemp(prefix=f"{job.id}-attempt-{attempt}-", dir=work_root))
        for sub in ("in", "out"):
            (attempt_dir / sub).mkdir(parents=True, mode=0o700)
        job.payload = cad_progress.phase_event(
            job.payload,
            attempt,
            "download",
            "Исходный PDF ревизии: чтение из хранилища и сверка SHA256",
            cad_progress.now(),
        )
        await session.commit()
        pdf = attempt_dir / "in" / "source.pdf"
        await _download(storage, revision, pdf)

        try:
            params = cad_monolith.load_params(settings)
        except DomainError as error:
            raise CadError(ErrorCode.CAD_ENGINE_UNAVAILABLE, error.detail) from error
        try:
            raw_params = params.path.read_bytes()
            params_valid = cad_service.params_sha256(json.loads(raw_params)) == params.sha256
        except OSError as error:
            raise CadError(
                ErrorCode.CAD_ENGINE_UNAVAILABLE, "параметры генератора монолита не читаются"
            ) from error
        except ValueError as error:
            raise CadError(
                ErrorCode.CAD_PARAMS_INVALID, "параметры генератора монолита не разобраны"
            ) from error
        if (
            not params_valid
            or params.sha256 != job.payload.get("params_sha256")
            or params.generator_version != job.payload.get("generator_version")
        ):
            raise CadError(ErrorCode.CAD_PARAMS_INVALID, "параметры или версия генератора изменены")
        params_file = attempt_dir / "in" / "params.json"
        params_file.write_bytes(raw_params)

        out_dir = attempt_dir / "out"
        job.payload = cad_progress.phase_event(
            job.payload,
            attempt,
            "worker",
            "Распознавание конструктива и масок монолита КР по PDF",
            cad_progress.now(),
        )
        await session.commit()
        outcome = await _run_while_owned(
            session,
            job,
            owner,
            attempt,
            _argv(
                settings,
                source=pdf,
                params=params_file,
                out_dir=out_dir,
                pages=pages,
            ),
            limit_seconds=float(settings.cad_total_timeout_seconds),
            poll_interval=settings.worker_heartbeat_interval_seconds,
            memory_limit_mb=settings.cad_max_memory_mb,
        )
        if outcome is None:
            log.warning("cad_lease_lost", job_id=str(job.id))
            return job
        code, output = outcome
        if code != 0:
            raise _generator_failure(code, output)
        files, document = _verified_output(out_dir, pages, job.payload.get("generator_version"))
        if not await _still_owned(session, job, owner, attempt):
            log.warning("cad_lease_lost", job_id=str(job.id))
            return job
        job.payload = cad_progress.phase_event(
            job.payload,
            attempt,
            "publish",
            "monolith_pages.json сверен, загрузка масок и сохранение листов",
            cad_progress.now(),
        )
        await session.commit()
        artifacts = await _upload(storage, job, revision.id, attempt, out_dir, files)
        if not await _still_owned(session, job, owner, attempt, lock=True):
            await _discard(storage, artifacts)
            log.warning("cad_lease_lost_before_publish", job_id=str(job.id))
            return job
        try:
            published_pages, polygons_sha256 = await cad_monolith.publish_pages(
                session,
                storage,
                workspace_id=workspace_id,
                project_id=project_id,
                revision_id=revision.id,
                job_id=job.id,
                attempt=attempt,
                document=document,
            )
        except DomainError as error:
            await _discard(storage, artifacts)
            raise CadError(error.code, error.detail) from error
        except StorageUnavailableError as error:
            await _discard(storage, artifacts)
            raise CadError(ErrorCode.STORAGE_UNAVAILABLE, "хранилище недоступно") from error
    except StorageUnavailableError:
        if artifacts:
            await _discard(storage, artifacts)
        if not await _still_owned(session, job, owner, attempt, lock=True):
            return job
        return await _fail(
            session, job, CadError(ErrorCode.STORAGE_UNAVAILABLE, "хранилище недоступно")
        )
    except CadError as failure:
        if not await _still_owned(session, job, owner, attempt, lock=True):
            return job
        return await _fail(session, job, failure)
    finally:
        if attempt_dir is not None:
            shutil.rmtree(attempt_dir, ignore_errors=True)

    elements_count = sum(len(page.elements) for page in document.pages)
    result = {
        "result_status": cad_monolith.RESULT_READY,
        "attempt": attempt,
        "generator_version": job.payload.get("generator_version"),
        "params_sha256": job.payload.get("params_sha256"),
        "input_sha256": revision.source_sha256,
        "monolith_pages_sha256": files[0]["sha256"],
        "page_indexes": pages,
        "counts": {
            "pages": published_pages,
            "with_masks": len(polygons_sha256),
            "elements": elements_count,
        },
        "polygons_sha256": {str(k): v for k, v in polygons_sha256.items()},
        "artifacts": artifacts,
    }
    log.info(
        "cad_monolith_finished",
        job_id=str(job.id),
        pages=published_pages,
        with_masks=len(polygons_sha256),
        elements=elements_count,
    )
    job.payload = cad_progress.finish_attempt(
        job.payload,
        attempt,
        cad_progress.now(),
        outcome="succeeded",
        result_status=cad_monolith.RESULT_READY,
    )
    return await jobs_service.succeed(session, job=job, payload={"cad_result": result})
