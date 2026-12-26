'use client';

import type { DocumentRevisionRead } from '@quantor/api-client';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, use, useMemo, useRef, useState, ViewTransition } from 'react';

import { CadQueuePopover } from '@/components/projects/CadQueuePopover';
import { DocumentPipelinePanel } from '@/components/projects/DocumentPipelinePanel';
import { DocumentSections } from '@/components/projects/DocumentSections';
import { ProjectBaseStatus } from '@/components/projects/ProjectBaseStatus';
import { ProjectProgress, ProjectProgressSkeleton } from '@/components/projects/ProjectProgress';
import { ProjectSections } from '@/components/projects/ProjectSections';
import { ProjectVolumes } from '@/components/projects/ProjectVolumes';
import { UploadFilesDialog } from '@/components/projects/UploadFilesDialog';
import { TopBar } from '@/components/shell/TopBar';
import {
  Button,
  ButtonLink,
  EmptyState,
  ErrorState,
  SegmentedControl,
  Skeleton,
  StatusBadge,
  cx,
} from '@/components/ui';
import { CAD_FEATURE } from '@/lib/cad/access';
import { cadActivityByDocument } from '@/lib/cad/document-activity';
import { cadSummaryByDocument } from '@/lib/cad/document-progress';
import { useCadQueue, useCadSummary } from '@/lib/cad/queue-queries';
import { splitDocumentGroups, type DocumentScope } from '@/lib/documentSections';
import { errorMessage, extractCode } from '@/lib/errors';
import { projectStatus } from '@/lib/format';
import { prefersReducedMotion } from '@/lib/motion';
import {
  documentOpenState,
  latestOpenableRevision,
  noTargetReason,
  type OpenState,
} from '@/lib/openability';
import { projectOpenTarget, revisionWorkspaceHref } from '@/lib/project-open-target';
import { projectExtraLinks } from '@/lib/project-sections';
import {
  useFeatures,
  useMeta,
  useProject,
  useProjectDocuments,
  useProjectRevisions,
  useUpdateDocumentCalc,
} from '@/lib/queries';
import { useHasPermission } from '@/lib/session';

/**
 * Карточка проекта.
 *
 * Отвечает на три вопроса: что загружено, что с этим происходит и что уже можно открыть.
 * Открываемость считается по каждому документу отдельно (`lib/openability`), а не по
 * первому попавшемуся PDF: проект с двумя чертежами не должен терять готовый из-за
 * порядка выдачи.
 */

interface IPageProps {
  params: Promise<{ projectId: string }>;
}

const ProjectPage = ({ params }: IPageProps) => {
  const { projectId } = use(params);
  const [uploading, setUploading] = useState(false);
  const [scope, setScope] = useState<DocumentScope>('calc');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const panelRef = useRef<HTMLDivElement>(null);

  const project = useProject(projectId);
  const documents = useProjectDocuments(projectId);
  const features = useFeatures();
  const meta = useMeta();
  const canEdit = useHasPermission('project.update');
  const updateCalc = useUpdateDocumentCalc(projectId);

  const items = useMemo(() => documents.data?.items ?? [], [documents.data]);
  const revisions = useProjectRevisions(
    projectId,
    items.map((document) => document.id),
  );
  const revisionsOf = (documentId: string): readonly DocumentRevisionRead[] =>
    revisions.byDocument.get(documentId)?.items ?? [];

  const grouped = useMemo(() => splitDocumentGroups(items), [items]);
  const activeGroups = scope === 'calc' ? grouped.calc : grouped.other;
  const visibleItems = useMemo(
    () => activeGroups.flatMap((group) => group.entries.map((entry) => entry.document)),
    [activeGroups],
  );

  const target = projectOpenTarget(items, revisionsOf);
  const states = items
    .map((document) => documentOpenState(document, revisionsOf(document.id)))
    .filter((state): state is OpenState => state !== null);

  const status = projectStatus(project.data?.last_job);
  const cadOn = features[CAD_FEATURE] === true;
  const cadQueue = useCadQueue(projectId, cadOn);
  const cadSummary = useCadSummary(projectId, cadOn);
  const activityByDocument = useMemo(
    () => cadActivityByDocument(cadQueue.data?.items),
    [cadQueue.data?.items],
  );
  const summaryByDocument = useMemo(() => cadSummaryByDocument(cadSummary.data), [cadSummary.data]);

  // Выбранный документ живёт в адресе (`?doc=`); без него или с чужим id - документ из
  // текущей вкладки («Для расчёта» / «Прочие»), а за неимением - любой в проекте.
  const requested = searchParams.get('doc');
  const selected =
    items.find((document) => document.id === requested) ??
    visibleItems.find((document) => document.id === target?.document.id) ??
    visibleItems[0] ??
    items.find((document) => document.id === target?.document.id) ??
    items[0] ??
    null;

  const handleToggleCalc = (documentId: string, includeInCalc: boolean): void => {
    updateCalc.mutate({ documentId, includeInCalc });
  };

  // Ход проверки есть, только когда CAD включён и в проекте есть листы.
  const progress =
    cadOn && cadSummary.data && cadSummary.data.sheets_total > 0 ? cadSummary.data : null;
  // Сводка приходит последней: место под неё держим, если листы в проекте есть. После отказа запрос
  // повторяется каждую минуту и снова «ждёт»: заготовка мигала бы, поэтому её больше нет.
  const progressPending =
    (project.data === undefined ? project.isPending : project.data.sheet_count > 0) &&
    (cadOn ? cadSummary.isPending && cadSummary.errorUpdatedAt === 0 : meta.isPending);

  // Разделы, которых нет в полосе: каркас здания и версии тендера.
  const extras = projectExtraLinks(projectId, features);

  const togglingId = updateCalc.isPending ? (updateCalc.variables?.documentId ?? null) : null;

  const selectDocument = (documentId: string): void => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('doc', documentId);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });

    // Узкий экран: панель под списком. Широкий: рядом, но могла уйти за край при прокрутке.
    const top = panelRef.current?.getBoundingClientRect().top ?? 0;
    const wide = window.matchMedia('(min-width: 1024px)').matches;
    if (!wide || top < 0 || top > window.innerHeight * 0.75) {
      const reduced = prefersReducedMotion();
      requestAnimationFrame(() =>
        panelRef.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }),
      );
    }
  };

  return (
    <>
      <TopBar
        crumbs={[{ label: 'Проекты', href: '/projects' }, { label: project.data?.name ?? '…' }]}
        status={status ? <StatusBadge tone={status.tone}>{status.label}</StatusBadge> : null}
        utility={cadOn ? <CadQueuePopover projectId={projectId} /> : null}
        sections={<ProjectSections projectId={projectId} current="summary" />}
        actions={
          <>
            <Button onClick={() => setUploading(true)}>Загрузить файл</Button>
            {target ? (
              <ButtonLink
                href={revisionWorkspaceHref(projectId, target.revision.id)}
                variant={progress ? 'default' : 'primary'}
              >
                Открыть рабочую область
              </ButtonLink>
            ) : (
              <Button
                variant={progress ? 'default' : 'primary'}
                disabled
                title={noTargetReason(states)}
              >
                Открыть рабочую область
              </Button>
            )}
          </>
        }
      />

      <main className="min-w-0 px-[var(--s-5)] py-[var(--s-6)] md:px-[var(--s-7)]">
        <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-[var(--s-6)]">
          {progressPending && <ProjectProgressSkeleton />}
          {progress && (
            <ProjectProgress
              projectId={projectId}
              summary={progress}
              documentIds={grouped.calc.flatMap((group) =>
                group.entries.map((entry) => entry.document.id),
              )}
              openRevisionOf={(documentId) => {
                const document = items.find((item) => item.id === documentId);
                return document
                  ? (latestOpenableRevision(document, revisionsOf(documentId))?.id ?? null)
                  : null;
              }}
            />
          )}
          {cadOn && <ProjectVolumes projectId={projectId} />}

          {extras.length > 0 && (
            <p className="m-0 flex flex-wrap justify-end gap-x-[var(--s-6)] text-sm">
              {extras.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="text-muted underline-offset-4 hover:text-text hover:underline max-lg:inline-flex max-lg:min-h-[44px] max-lg:items-center"
                >
                  {link.label}
                </Link>
              ))}
            </p>
          )}

          {/* Документы - под объёмами: слева список, справа обработка; каждая колонка листается. */}
          <div className="grid items-start gap-[var(--s-6)] lg:grid-cols-[minmax(320px,1fr)_minmax(0,2fr)]">
            <section className="overflow-hidden rounded-[var(--radius-md)] border border-border-strong bg-surface lg:flex lg:max-h-[80dvh] lg:flex-col">
              <header className="flex shrink-0 flex-wrap items-center justify-between gap-[var(--s-4)] border-b border-border px-[var(--s-6)] py-[var(--s-3)]">
                <h2 className="flex min-h-[var(--h-ctl)] items-center gap-[var(--s-5)] text-lg font-semibold max-md:min-h-[44px]">
                  Документы
                  {documents.data && (
                    <span className="mono text-xs font-normal text-muted">
                      {documents.data.total}
                    </span>
                  )}
                </h2>
                {items.length > 0 && (
                  <SegmentedControl<DocumentScope>
                    label="Категория документов"
                    compact
                    value={scope}
                    onChange={setScope}
                    className="gap-[var(--s-2)] border border-border bg-surface-muted/65 p-[3px]"
                    options={[
                      {
                        value: 'calc',
                        label: (
                          <span className="inline-flex items-center gap-[var(--s-3)]">
                            <span>Для расчёта</span>
                            <span
                              className={cx(
                                'mono rounded-full px-[6px] py-[1px] text-micro leading-none font-semibold',
                                scope === 'calc'
                                  ? 'bg-accent/20 text-accent'
                                  : 'bg-surface text-muted',
                              )}
                            >
                              {grouped.calcCount}
                            </span>
                          </span>
                        ),
                      },
                      {
                        value: 'other',
                        label: (
                          <span className="inline-flex items-center gap-[var(--s-3)]">
                            <span>Прочие</span>
                            <span
                              className={cx(
                                'mono rounded-full px-[6px] py-[1px] text-micro leading-none font-semibold',
                                scope === 'other'
                                  ? 'bg-accent/20 text-accent'
                                  : 'bg-surface text-muted',
                              )}
                            >
                              {grouped.otherCount}
                            </span>
                          </span>
                        ),
                      },
                    ]}
                  />
                )}
              </header>

              <div className="px-[var(--s-6)] lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain">
                {updateCalc.isError && (
                  <p
                    role="alert"
                    className="mt-[var(--s-4)] rounded-[var(--radius-sm)] border border-danger/30 bg-danger/10 px-[var(--s-4)] py-[var(--s-3)] text-xs text-danger"
                  >
                    Не удалось изменить состав расчёта:{' '}
                    {errorMessage(extractCode(updateCalc.error))}
                  </p>
                )}

                {documents.isPending && <Skeleton className="my-[var(--s-6)] h-[64px] w-full" />}

                {documents.isError && (
                  <div className="py-[var(--s-6)]">
                    <ErrorState
                      title="Не удалось загрузить документы"
                      onRetry={() => void documents.refetch()}
                    />
                  </div>
                )}

                {documents.data?.items.length === 0 && (
                  <div className="py-[var(--s-6)]">
                    <EmptyState
                      compact
                      title="Документов пока нет"
                      description="Загрузите PDF или распознанный пакет — они появятся здесь."
                      action={<Button onClick={() => setUploading(true)}>Загрузить файл</Button>}
                    />
                  </div>
                )}

                {items.length > 0 && activeGroups.length === 0 && (
                  <div className="py-[var(--s-6)]">
                    {scope === 'calc' ? (
                      <EmptyState
                        compact
                        title="Документов для расчёта нет"
                        description="Остальные загруженные файлы находятся на вкладке «Прочие»."
                        action={
                          grouped.otherCount > 0 ? (
                            <Button onClick={() => setScope('other')}>
                              Показать «Прочие» ({grouped.otherCount})
                            </Button>
                          ) : undefined
                        }
                      />
                    ) : (
                      <EmptyState
                        compact
                        title="Прочих документов нет"
                        description="Все документы проекта включены в расчёт."
                        action={
                          grouped.calcCount > 0 ? (
                            <Button onClick={() => setScope('calc')}>
                              Перейти «Для расчёта» ({grouped.calcCount})
                            </Button>
                          ) : undefined
                        }
                      />
                    )}
                  </div>
                )}

                {activeGroups.length > 0 && (
                  <DocumentSections
                    key={projectId}
                    projectId={projectId}
                    documents={items}
                    groups={activeGroups}
                    revisionsOf={(documentId) => revisions.byDocument.get(documentId)}
                    selectedId={selected?.id ?? null}
                    onSelect={selectDocument}
                    onToggleCalc={canEdit ? handleToggleCalc : undefined}
                    togglingId={togglingId}
                    activityByDocument={activityByDocument}
                    summaryByDocument={scope === 'calc' ? summaryByDocument : undefined}
                  />
                )}
              </div>
            </section>

            <div className="min-w-0 lg:flex lg:max-h-[80dvh] lg:flex-col">
              <div
                ref={panelRef}
                className="scroll-mt-[var(--s-6)] lg:flex lg:min-h-0 lg:flex-col lg:[&>section]:min-h-0"
              >
                <ProjectBaseStatus projectId={projectId} />
                {selected ? (
                  <DocumentPipelinePanel
                    key={selected.id}
                    projectId={projectId}
                    document={selected}
                    revisions={revisions.byDocument.get(selected.id)?.items ?? null}
                    cadEnabled={cadOn}
                    importJob={project.data?.last_job ?? null}
                    onToggleCalc={canEdit ? handleToggleCalc : undefined}
                    toggling={togglingId === selected.id}
                  />
                ) : (
                  <section className="overflow-hidden rounded-[var(--radius-md)] border border-border-strong bg-surface">
                    <header className="flex shrink-0 flex-wrap items-center gap-[var(--s-4)] border-b border-border px-[var(--s-6)] py-[var(--s-3)]">
                      <h2 className="flex min-h-[var(--h-ctl)] items-center text-sm font-medium max-md:min-h-[44px]">
                        Обработка
                      </h2>
                    </header>
                    <div className="px-[var(--s-6)] py-[var(--s-5)]">
                      {documents.isPending ? (
                        <Skeleton className="h-[96px] w-full" />
                      ) : (
                        <p className="text-sm text-muted">
                          Выберите документ, чтобы увидеть обработку.
                        </p>
                      )}
                    </div>
                  </section>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>

      <UploadFilesDialog
        projectId={projectId}
        open={uploading}
        onClose={() => setUploading(false)}
      />
    </>
  );
};

// useSearchParams требует границы приостановки: без неё маршрут не предрендерится.
const ProjectRoute = ({ params }: IPageProps) => (
  <Suspense fallback={null}>
    <ViewTransition
      enter={{ 'nav-forward': 'nav-forward', 'nav-back': 'nav-back', default: 'none' }}
      exit={{ 'nav-forward': 'nav-forward', 'nav-back': 'nav-back', default: 'none' }}
      default="none"
    >
      <ProjectPage params={params} />
    </ViewTransition>
  </Suspense>
);

export default ProjectRoute;
