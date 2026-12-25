'use client';

import type { CadProjectSummaryRead } from '@quantor/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState, type FC } from 'react';

import { Button, Skeleton, cx } from '@/components/ui';
import { findNextReviewHref, reviewDocumentIds } from '@/lib/cad/next-review';
import { errorMessage, extractCode } from '@/lib/errors';
import { progressSegments, progressTitle } from '@/lib/project-progress';
import { useMounted } from '@/lib/use-mounted';

import { ChangePop } from './ChangePop';
import { PROGRESS_FILLS, SheetStatesBar } from './SheetStatesBar';

interface IProjectProgressProps {
  readonly projectId: string;
  readonly summary: CadProjectSummaryRead;
  /** Документы в порядке списка на странице. */
  readonly documentIds: readonly string[];
  /** Последняя открываемая ревизия документа; `null` - открывать нечего. */
  readonly openRevisionOf: (documentId: string) => string | null;
}

const CARD =
  'flex flex-col gap-[var(--s-5)] rounded-[var(--radius-md)] border border-border-strong bg-surface px-[var(--s-6)] py-[var(--s-6)] md:px-[var(--s-7)]';

/** Место блока, пока сводка по листам считается: страница под ним не сдвигается. */
export const ProjectProgressSkeleton: FC = () => (
  <section role="status" aria-label="Загружается ход проверки листов" className={CARD}>
    <div className="flex flex-col items-start gap-x-[var(--s-7)] gap-y-[var(--s-5)] md:flex-row md:items-center md:justify-between">
      <Skeleton className="h-[26px] w-[260px] max-w-full" />
      <Skeleton className="h-[44px] w-[238px] max-w-full" />
    </div>
    <Skeleton className="h-[16px] w-full" />
    <Skeleton className="h-[21px] w-[420px] max-w-full max-md:h-[50px]" />
  </section>
);

/** Верх главной проекта: сколько листов посчитано, их состояния и переход к следующей проверке. */
export const ProjectProgress: FC<IProjectProgressProps> = ({
  projectId,
  summary,
  documentIds,
  openRevisionOf,
}) => {
  const router = useRouter();
  const alive = useMounted();
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const segments = progressSegments(summary);
  const revisionIds = reviewDocumentIds(summary, documentIds).flatMap((id) => {
    const revision = openRevisionOf(id);
    return revision ? [revision] : [];
  });
  const nothing = (summary.sheets_review ?? 0) === 0;

  const openNext = async (): Promise<void> => {
    setPending(true);
    setFailure(null);
    try {
      const href = await findNextReviewHref(client, projectId, revisionIds);
      // Пока лист искали, человек мог уйти в другой раздел: уводить его оттуда нельзя.
      if (href && alive.current) router.push(href);
    } catch (error) {
      setFailure(errorMessage(extractCode(error)));
    } finally {
      setPending(false);
    }
  };

  return (
    <section aria-label="Проверка листов" className={CARD}>
      <div className="flex flex-col items-start gap-x-[var(--s-7)] gap-y-[var(--s-5)] md:flex-row md:items-center md:justify-between">
        <h2 className="m-0 text-xl leading-tight font-semibold md:text-[26px]">
          {progressTitle(summary)}
        </h2>
        <Button
          variant="primary"
          disabled={pending || nothing || revisionIds.length === 0}
          title={nothing ? 'Непроверенных листов нет' : undefined}
          onClick={() => void openNext()}
          className="min-h-[44px] flex-none px-[var(--s-7)] text-md"
        >
          {pending ? 'Открываем…' : 'Проверить следующий лист'}
        </Button>
      </div>
      <SheetStatesBar segments={segments} className="h-[16px] rounded-[5px]" live />
      <ul className="m-0 flex list-none flex-wrap gap-x-[var(--s-7)] gap-y-[var(--s-4)] p-0 text-md">
        {segments.map((segment) => (
          <li key={segment.key} className="flex items-center gap-[var(--s-4)]">
            <span
              aria-hidden="true"
              className={cx('relative size-[12px] rounded-[3px]', PROGRESS_FILLS[segment.key])}
            >
              {segment.key === 'running' && (
                <span className="absolute inset-0 rounded-[3px] bg-accent motion-safe:animate-ping motion-reduce:hidden" />
              )}
            </span>
            <ChangePop value={segment.count} className="tabular font-semibold">
              {segment.count}
            </ChangePop>
            {segment.label}
          </li>
        ))}
      </ul>
      {failure !== null && (
        <p role="alert" className="m-0 text-sm text-danger">
          Не удалось открыть лист: {failure}
        </p>
      )}
    </section>
  );
};
