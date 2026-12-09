# GEMINI.md — Quantor / QTO Portal

Инструкции для Antigravity по проекту Quantor (портал автоматизированного подсчёта строительных объёмов по проектной документации).
Синхронизировано с `CLAUDE.md` (полный текст и детали пакетов промтов — в `CLAUDE.md` и `docs/adr/`).

## Активные треки

- **Stage 2B — AI Geometry Lab** ([ADR-0020](docs/adr/0020-napravlenie-stage-2b-ai-geometry-lab.md)): `_prompts/stage2b_ai_geometry_qwen/`, строго по одному промту за раз.
- **Расчётный контур стадии П (`calc`)** ([ADR-0030](docs/adr/0030-raschyotnyj-kontur-stadii-p.md)): `_prompts/calc_portal_stage_p/`, по одному промту, STOP после каждого.
- **Пожаротушение в `calc` (`CalcDiscipline.APT`)** ([ADR-0033](docs/adr/0033-pozharotushenie-v-raschyotnom-konture.md), [ADR-0034](docs/adr/0034-avtomaticheskaya-trassirovka-pozharotusheniya.md)): `_prompts/calc_fire_stage_p/` (F00–F13), по одному промту, STOP после каждого.
- **MEP-эксперимент П → РД → ВОР** ([ADR-0027](docs/adr/0027-mep-gipoteza-p-rd-vor-izolirovannyj-eksperiment.md), [ADR-0028](docs/adr/0028-mep-semanticheskoe-raspoznavanie-v-scope.md)): `_prompts/mep_p_to_rd_v3/`, статус в `docs/mep/MEP_EXPERIMENT_STATE.md`.
- **Трек «Модель здания»** ([ADR-0035](docs/adr/0035-model-zdaniya-i-versiya-tendera.md), `docs/building-model/00-plan.md`): контур за флагом `model.auto` (закрыт до условий ADR-0035); его исключения из запретов действуют только внутри этого контура.
- **Пилот CAD PDF→DXF и «Конструкции CAD»** ([ADR-0036](docs/adr/0036-pilot-cad-v-boyu-i-3d-dxf.md), [ADR-0038](docs/adr/0038-podschyot-kladki-i-monolita-v-pilote-cad.md)): флаг `cad.export` на одно пространство, отдельный сервис `quantor-cad-worker` (PyMuPDF, Shapely, Pillow — только в его образе), `tools/cad_walls` в исполнителе CAD, не обмер и не `calc`.
- **Ручной пилот** `_prompts/faststart_manual_pilot/`: P00–P02 закрыты, P03–P08 на паузе.

## Стек

Зафиксирован в [ADR-0000](docs/adr/0000-otstuplenie-ot-obshchego-steka.md):

- `apps/web` — Next.js (App Router) + React + TypeScript strict, Tailwind, TanStack Query, Zustand, Zod
- `apps/api` — Python 3.12 + FastAPI + Pydantic v2 + SQLAlchemy 2 async + Alembic
- `packages/api-client` — TypeScript-клиент, **генерируется** из OpenAPI, руками не правится
- `infra` — PostgreSQL/PostGIS и MinIO в Docker Compose
- `vision/` — отдельный офлайн ML-контур (не импортируется в `apps/api`)

## Команды

```bash
pnpm install && pnpm run setup   # node- и python-зависимости
pnpm infra:up                    # postgres + minio
pnpm dev                         # api :8000 + web :3000
pnpm lint                        # ruff + eslint
pnpm typecheck                   # mypy + tsc
pnpm test                        # pytest + vitest
pnpm build                       # генерация клиента + сборка web
pnpm db:migrate                  # alembic upgrade head
pnpm api-client:generate         # FastAPI -> openapi.json -> TS
pnpm benchmark:measurement       # точность и стоимость измерительного ядра
pnpm benchmark:geometry          # валидатор многоугольника и area_with_holes.v1 (ADR-0026)
pnpm benchmark:viewer            # просмотрщик: холсты, память, отрисовка, панорама (ADR-0024)
pnpm planswift <команда>         # офлайн PlanSwift (вне git)
pnpm test:planswift              # ruff, mypy, pytest импортёра на синтетике
pnpm vision <команда>            # ML-контур vision/ (BLOCKED без GPU)
pnpm test:vision                 # ruff, mypy, pytest каркаса vision и лицензионный гейт
pnpm lint:licenses               # гейт лицензий моделей по манифестам (vision/licenses)
```

### Боевая выкладка

- Инструкции: `deploy.md` и `deploy/README.md` (ADR-0032).
- Образы собирает `publish.yml` в GHCR; боевой сервер — **`suvpn`** (SSH-алиас `suvpn`), обновление через `deploy/update.sh <git-sha>`.
- С 2026-11-13 Quantor живёт **только на `suvpn`** ([ADR-0046](docs/adr/0046-pereezd-boevogo-stenda-na-suvpn.md)). Прежний сервер `quantor` (Selectel) выведен — **на него не деплоить**.
- Вход в бою: `AUTH_MODE=local` с одобрением в админке (ADR-0031); первый админ — `python -m app.cli create-admin`.

## Границы этапа и глобальные запреты

Stage 1, 1.5 и 2A закрыты (ручное измерительное ядро: `TakeoffItem`, `Measurement`, Count/Line/Polyline/Polygon, `count.v1` / `length.v1` / `area.v1`).

**Флаги возможностей** ([ADR-0023](docs/adr/0023-pilotnyj-flag-zakryvaet-vozmozhnost-na-servere.md) — закрывают возможность и в UI, и на сервере):

- `takeoff.manual` — готов, выключен по умолчанию, включается на пространство через админку.
- `takeoff.ai`, `models.gateway` — выключены, не включаются до гейтов производственной интеграции.
- `calc.portal` — выключен до PASS инженерного гейта стадии П после PROMPT 06 и решения владельца.
- `reports` — не включается.

**Разрешено на Stage 2B:**

- масштабируемый просмотрщик, валидность геометрии и отверстия многоугольника;
- офлайн-импорт PlanSwift и сборка датасета вне git и вне `apps/api`;
- отдельный ML-контур `vision/` (ADR-0021);
- модели только из матрицы лицензий (`docs/stage2b/model-license-matrix.md`): SAM 2, MobileSAM, официальные Qwen3-VL 2B/4B/8B Instruct; Unsloth — только локально (без распространения окружения, без Studio, чекпоинт грузится без Unsloth);
- промты 19–24 — только после PASS Prompt 18 и утверждения владельцем.

**Глобально запрещено:**

- выдавать моделью физическую величину (метры и м² считает только детерминированный движок);
- автоопределение масштаба, включая чтение надписи `М 1:100` (кроме масштаба преобразования CAD по размерным цепочкам движка, ADR-0045);
- автоматическое распознавание размерных линий;
- семантические строительные правила и вычитание проёмов в измерительном ядре (в `calc` правила — только версионированные записи Rule Registry с источником и статусом, ADR-0030);
- стоимость, расценки, ставки и валюта везде, включая `calc` (объём/масса — только как `ExpectedQuantity` в `calc` с происхождением; исключение — расчётный отчёт эксперимента MEP);
- извлечение данных из BIM (`RVT/NWD/NWC/IFC`) — файлы только хранятся;
- генерация Revit/IFC (кроме закрытого контура `model.auto` по ADR-0035), `ProjectGraph` и агентный runtime;
- сметный движок и ВОР Quantor как рабочий отчёт;
- сравнение ревизий чертежа;
- отправка клиентских чертежей, ВОР, таблиц и данных PlanSwift во внешние API без решения владельца;
- Ultralytics без решения о коммерческой лицензии; Unsloth Studio внутри Quantor;
- `torch`, `SAM`, `OpenCV`, `Transformers`, `Unsloth` в процессе `apps/api`;
- менять test-разбиение по результатам модели.

## Ключевые ограничения треков

Перед работой в конкретном треке сверяться с его разделом в `CLAUDE.md` и ADR.

### Расчётный контур стадии П (`calc`, флаг `calc.portal`)

- Результат — Расчётный паспорт системы (`ExpectedQuantity`: `MINIMUM / EXPECTED / TENDER_SAFE`), не ВОР и не смета.
- Факты живут только в `Facts Registry`; отдельного расчётного импорта XLSX/CSV нет (общий конвейер документов).
- Инженерные правила — только версионированные записи Rule Registry (утверждённая версия неизменна триггером БД; нельзя утверждать кодом/миграцией/от имени вымышленного инженера; инженерное число в калькуляторе — только параметр утверждённого правила). Правила старого портала — карантинный каталог `UNVERIFIED_LEGACY`, в расчёт не идут.
- **Запрещено:** числа от моделей и вызовы LLM до шлюза; любые данные ВОР Заказчика как вход расчёта (качественные факты ВОР имеют `calculation_eligible = false`, количественные не принимаются; ВОР — только сверка после расчёта); цены/ставки/валюта/НДС; запись в таблицы обмера/MEP/`Region`; изменения legacy-v1, `uploads.py`, геометрии, калибровки, Quantity Engine 0.3.1, MEP v0.3; новый OCR/растр/детекторы; молчаливые умолчания (`None` ≠ `0`); сущности будущих промтов (только контракты); код и данные старого портала в git.

### Пожаротушение в `calc` (`CalcDiscipline.APT`, флаг `calc.portal`)

- Действуют все запреты `calc`. Схема ВК — топология, оросители в объём идут по АР, расхождения «схема ↔ АР» — вопросы.
- Геометрия АР и трассы строятся генератором в исполнителе заданий (ADR-0034): только векторный PDF через `pypdf`, масштаб — калибровка человеком, результат — кандидат до принятия человеком; `calc` читает только факты.
- **Запрещено:** `PyMuPDF`, растр страницы, OCR, `OpenCV`, `Shapely`, `pypdfium2` в `apps/api`; автоопределение масштаба; разбор PDF и трассировка внутри `calc`; генератор в процессе API; непринятый кандидат в расчёте; подсчёт значков схем до F13; скрипты навыка и данные объекта 339 в git.

### MEP-эксперимент (`mep_rd_hypothesis_v1`)

- Синтетическая фаза заморожена (контракты v0.3, Quantity Engine 0.3.1, MOCK `/experiments/mep`, сценарии A/B/C/D — регрессионные фикстуры).
- **Запрещено:** менять legacy-v1, геометрию, калибровку, `Measurement`, `count.v1`/`length.v1`/`area.v1` ради MEP (только адаптеры); второй OCR/распознаватель и правки `pdf.js`; держать ML/датасеты/модели цены в `apps/api` (они в `vision/`); тяжёлое обучение без команды владельца; выдавать `inferred` за `observed`; разносить П и РД одного проекта по разным fold; запись в Revit/IFC; клиентские данные в git и внешних API.

## Архитектурные правила

- Бинарники, маски, веса и датасеты — только в объектном хранилище (MinIO/S3), никогда в PostgreSQL; в БД только ключи и хеши ([ADR-0002](docs/adr/0002-hranenie-binarnyh-fajlov.md)).
- Загрузка и выгрузка — потоковые, с ограниченной памятью. Никакого base64 в JSON.
- `DocumentRevision` неизменяем; повторная загрузка создаёт новую ревизию ([ADR-0003](docs/adr/0003-neizmenyaemye-revizii.md)).
- `Region` ≠ `PredictionCandidate` ≠ `Measurement` ≠ `Quantity` ≠ `ProjectFact` ≠ `ExpectedQuantity` — не переиспользовать и не смешивать таблицы ([ADR-0008](docs/adr/0008-koordinaty-i-proishozhdenie.md), [ADR-0022](docs/adr/0022-kandidat-predskazaniya-otdelyon-ot-izmereniya.md)).
- Непроверенное предсказание не входит в итог: принятие создаёт `Measurement(source=ai)` доверенным сервисом; ручной HTTP-эндпоинт `source` не принимает.
- Происхождение модели обязательно: хеши весов, входа/выхода, версии конфигов.
- Координаты нормализованы от левого верхнего угла; не зависят от разрешения растра. Поворот страницы к координатам `legacy-v1` повторно не применяется (ADR-0008).
- `Sheet.width_px/height_px` — размер растра распознавалки, **никогда** не участвует в расчёте физических величин.
- Измеренные длины и площади — только через каноническую геометрию PDF и явную калибровку; результат клиента не источник правды; расчётные `ExpectedQuantity` не маркируются как измеренные.
- Слои наложения — Canvas2D; WebGL только после замера ([ADR-0015](docs/adr/0015-sloi-nalozheniya-na-canvas2d.md)).
- У задания явная область видимости: пустой `workspace_id` — только общесистемное задание, невидимое пространствам.
- Пользовательские архивы недоверенные: обязательна защита от path traversal и zip-бомб.
- `crop_url` из legacy-пакета сервер **не загружает никогда**.
- Контракт API один — OpenAPI (`pnpm api-client:generate`). Ручные TS-DTO запрещены.
- Тяжёлые зависимости просмотрщика (`pdfjs-dist`, WebGL) грузятся только на маршруте рабочей области.
- Панорамирование и зум не проходят через состояние React ([ADR-0004](docs/adr/0004-arhitektura-prosmotrshchika.md)).
- Бизнес-логика не зависит от имени конкретной модели ([ADR-0006](docs/adr/0006-shlyuz-modelej.md)).
- Флаг пилотной возможности проверяется и в UI, и на сервере (ADR-0023).
- Claude Code, Cursor и Antigravity — инструменты разработки, не часть продукта.

## Правила работы

- Сначала читать, потом менять. Репозиторий не считать пустым.
- Строгая типизация: `any`, `# type: ignore`, отключение правил линтера запрещены — ошибка чинится кодом.
- Не удалять полезную существующую архитектуру ради шаблона; расхождения оформлять новым ADR.
- После изменений прогонять `lint` / `typecheck` / `test` релевантных частей.
- `git commit`, `push`, `merge` — **только по явной команде пользователя**.
- `.env` не изменять.
- Не копировать бренд и оформление Kreo (ориентироваться только на сценарии).
- Не начинать следующий промт этапа самостоятельно.
- В git не попадают приватные данные PlanSwift, растры, датасеты, веса, данные старого портала, ВОР, квартирография и ТУ Заказчика — в репозитории только синтетические fixtures.
- `BLOCKED` не записывается как `PASS`: невыполнимый в среде шаг помечается честно.

## Оркестрация агентов и `/teamwork`

Система оркестрации для Antigravity оформлена локальным проектным плагином [quantor-orchestrator](.agents/plugins/quantor-orchestrator/README.md) (правила, 5 ролевых подагентов, 2 навыка, Python-воркфлоу и `PreToolUse`-предохранители):

- **Роли и гибридная маршрутизация моделей**: `quantor-scout` (`flash_lite`, только чтение), `quantor-checker` (`flash`, прогон проверок), `quantor-docs` (`flash`, только `docs/`), `quantor-implementer` (`inherit`, код по ТЗ; `workspace="share"` при параллельных авторах), `quantor-reviewer` (`pro`, независимое ревью diff в чистом контексте).
- **3 уровня**: подагенты (`invoke_subagent`) → конвейеры `run_workflow` (`review_gate.py`, `module_audit.py`) → `/teamwork` (координатор подключает навык `quantor-teamwork-bridge` с теми же ролями, каналами, `workspace="share"` и гибридной политикой моделей).
- **Предохранители**: `hooks.json` автоматически блокирует `git add -A`/`git add .`/`git commit -a`, правку `.env` и деплой на выведенный сервер `quantor` (Selectel).

## Документация

- `docs/adr/` — архитектурные решения
- `docs/architecture/` — аудит и целевая архитектура
- `docs/stage1/`, `docs/stage1_5/`, `docs/stage2a/`, `docs/stage2b/` — отчёты этапов
- `docs/calc/`, `docs/calc/fire/` — отчёты `calc` и пожаротушения
- `docs/mep/` — отчёты MEP-эксперимента
- `docs/building-model/` — план трека «Модель здания»
- `_prompts/` — пакеты промтов активных и закрытых треков

## Git и параллельные сессии

- Remote: `origin` (`github.com/baldmaxim/Quantor`), ветка `main`. Сообщения коммитов — на русском, кратко.
- В рабочем дереве могут быть правки параллельных сессий:
  - Индексировать **только свои файлы поимённо** (`git add <пути>`). `git add -A`, `git add .`, `git commit -a` — **запрещены**.
  - Чужие и непонятные правки не трогать и не откатывать.
  - Перед коммитом проверять `git diff --cached --stat`; перед пушем — `git log origin/<ветка>..HEAD` (только свои коммиты).
  - При новой миграции Alembic проверять, что `alembic heads` даёт один head и ревизия не занята.
  - Операции на общее дерево (`pull`, `rebase`, `merge`, `stash`, `checkout`/`switch`, `reset`, `restore`, `clean`) и выкатка на сервер — только после согласования / явного подтверждения пользователя (при активных параллельных сессиях в проекте не затирать незакоммиченные правки).
