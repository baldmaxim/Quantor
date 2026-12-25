'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, type FC } from 'react';

import { ProjectSections } from '@/components/projects/ProjectSections';
import { TopBar } from '@/components/shell/TopBar';
import { Button, EmptyState, ErrorState, SkeletonRows, cx } from '@/components/ui';
import { ClearableInput } from '@/components/ui/ClearableInput';
import { cadAccess } from '@/lib/cad/access';
import { cadErrorText } from '@/lib/cad/errors';
import {
  defaultRemarkFilter,
  matchesRemarkFilter,
  matchesRemarkSearch,
  parseRemarkFilter,
  remarkRef,
  type RemarkFilter,
} from '@/lib/cad/remark-list';
import { useCadProjectRemarks, useExportCadRemarks } from '@/lib/cad/remark-thread-queries';
import { extractCode } from '@/lib/errors';
import { useFeatures, useMeta, useProject } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { useCompact } from '@/lib/use-compact';

import { NewRemarkButton } from './NewRemarkButton';
import { RemarkCard } from './RemarkCard';
import { RemarkFilters } from './RemarkFilters';
import { RemarkList } from './RemarkList';

/**
 * Замечания проекта (ADR-0066). Фильтр и выбранное замечание - в адресе, поэтому «назад» работает.
 * От lg выбрано первое замечание фильтра; от xl - три колонки: список, место на листе, панель.
 * Ниже lg карточка занимает место списка и возвращается кнопкой «К списку».
 */

interface IScreenProps {
  readonly projectId: string;
}

const MAIN = 'flex min-w-0 flex-1 flex-col lg:min-h-0 lg:overflow-hidden';
const PAD = 'px-[var(--s-5)] py-[var(--s-5)] md:px-[var(--s-6)]';

export const RemarksScreen: FC<IScreenProps> = ({ projectId }) => {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const meta = useMeta();
  const access = cadAccess(meta.isSuccess, useFeatures());
  const project = useProject(projectId);
  const remarks = useCadProjectRemarks(projectId, access === 'open');
  const userId = useSession().data?.user?.id ?? null;
  const exporting = useExportCadRemarks(projectId);
  const [search, setSearch] = useState('');
  const compact = useCompact();

  const items = remarks.data?.items ?? [];
  const counts = remarks.data?.counts ?? null;
  const filter =
    parseRemarkFilter(params.get('filter')) ?? (counts ? defaultRemarkFilter(counts) : 'open');
  const selected = params.get('remark');
  // Выбранное ищется во всём списке: после действия оно уходит из фильтра, а карточка остаётся.
  const card = items.find((item) => remarkRef(item) === selected) ?? null;
  const visible = items.filter(
    (item) => matchesRemarkFilter(item, filter, userId) && matchesRemarkSearch(item, search),
  );

  const hrefOf = (nextFilter: RemarkFilter, nextRemark: string | null) => {
    const next = new URLSearchParams(params.toString());
    next.set('filter', nextFilter);
    if (nextRemark === null) next.delete('remark');
    else next.set('remark', nextRemark);
    return `${pathname}?${next.toString()}`;
  };
  const go = (nextFilter: RemarkFilter, nextRemark: string | null) =>
    router.push(hrefOf(nextFilter, nextRemark), { scroll: false });

  // На широком экране карточка не пустует. Выбор пишется в адрес, чтобы после действия она не
  // перескочила на соседнее; на узком экране это увело бы со списка, поэтому там выбирает человек.
  const preselect = !compact && selected === null && visible[0] ? remarkRef(visible[0]) : null;
  const preselectHref = preselect === null ? null : hrefOf(filter, preselect);
  useEffect(() => {
    if (preselectHref !== null) router.replace(preselectHref, { scroll: false });
  }, [preselectHref, router]);

  if (access === 'pending') {
    return (
      <main className={cx(MAIN, PAD)}>
        <SkeletonRows rows={6} />
      </main>
    );
  }

  if (access === 'hidden') {
    return (
      <main className={cx(MAIN, PAD)}>
        <EmptyState title="Страница не найдена" />
      </main>
    );
  }

  const numbers: Readonly<Record<RemarkFilter, number | null>> = {
    open: counts?.open ?? null,
    mine: counts?.mine_open ?? null,
    check: counts?.fixed ?? null,
    closed: counts?.closed ?? null,
  };

  return (
    <>
      <TopBar
        crumbs={[
          { label: 'Проекты', href: '/projects' },
          { label: project.data?.name ?? '…', href: `/projects/${projectId}` },
        ]}
        sections={<ProjectSections projectId={projectId} current="remarks" />}
      />
      <main className={MAIN}>
        <div className="flex flex-none flex-wrap items-center gap-[var(--s-4)] border-b border-border-strong bg-surface px-[var(--s-5)] py-[var(--s-4)] md:px-[var(--s-6)]">
          <h2 className="mr-[var(--s-3)] text-lg font-semibold">Замечания</h2>
          <RemarkFilters value={filter} numbers={numbers} onChange={(value) => go(value, null)} />
          <div className="ml-auto flex flex-wrap gap-[var(--s-4)]">
            <Button
              disabled={exporting.isPending || items.length === 0}
              onClick={() => exporting.mutate()}
              className="max-md:h-[44px]"
            >
              Выгрузить в Excel
            </Button>
            <NewRemarkButton projectId={projectId} />
          </div>
        </div>
        {exporting.isError && (
          <p role="alert" className="px-[var(--s-5)] py-[var(--s-3)] text-xs text-danger">
            Не удалось выгрузить в Excel. {cadErrorText(exporting.error)}
          </p>
        )}

        {remarks.isPending && (
          <div className={PAD}>
            <SkeletonRows rows={6} />
          </div>
        )}
        {remarks.isError && (
          <div className={PAD}>
            <ErrorState
              title="Замечания не загрузились"
              code={extractCode(remarks.error)}
              description={cadErrorText(remarks.error)}
              onRetry={() => void remarks.refetch()}
            />
          </div>
        )}
        {remarks.data && items.length === 0 && (
          <div className={PAD}>
            <EmptyState
              title="Замечаний пока нет"
              description="Замечание ставится на листе CAD: отметьте участок в разделе «Замечания»."
            />
          </div>
        )}
        {items.length > 0 && (
          <div className="grid min-w-0 grid-cols-1 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(280px,370px)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
            <section
              aria-label="Список"
              className={cx(
                'flex min-w-0 flex-col bg-surface lg:min-h-0 lg:border-r lg:border-border-strong',
                card !== null && 'max-lg:hidden',
              )}
            >
              <div className="flex-none border-b border-border p-[var(--s-4)]">
                <ClearableInput
                  label="Поиск замечаний"
                  placeholder="Текст, лист, исполнитель"
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onClear={() => setSearch('')}
                  wrapperClassName="w-full"
                />
              </div>
              <div className="min-w-0 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain">
                {visible.length > 0 ? (
                  <RemarkList
                    items={visible}
                    selected={selected}
                    onSelect={(item) => go(filter, remarkRef(item))}
                  />
                ) : (
                  <p className={cx('text-sm text-muted', PAD)}>По этому фильтру замечаний нет.</p>
                )}
              </div>
            </section>
            <div
              className={cx(
                'flex min-w-0 flex-col lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain',
                card === null && 'bg-canvas-well max-lg:hidden',
              )}
            >
              {card ? (
                <>
                  <div className="flex-none bg-surface px-[var(--s-5)] py-[var(--s-3)] lg:hidden">
                    <Button onClick={() => go(filter, null)} className="max-md:h-[44px]">
                      К списку
                    </Button>
                  </div>
                  <RemarkCard key={remarkRef(card)} projectId={projectId} item={card} />
                </>
              ) : (
                <p className={cx('text-sm text-text', PAD)}>Выберите замечание в списке.</p>
              )}
            </div>
          </div>
        )}
      </main>
    </>
  );
};
