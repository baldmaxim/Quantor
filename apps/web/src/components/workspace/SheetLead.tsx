'use client';

import type { FC } from 'react';

import { SectionMark } from '@/components/cad/SectionMark';
import { StatusBadge, type BadgeTone } from '@/components/ui';
import { IconChevronLeft, IconChevronRight } from '@/components/ui/icons';
import { ToolButton } from '@/components/workspace/Toolbar';
import type { SectionId } from '@/lib/documentSections';

interface ISheetLeadProps {
  /** Документ и номер листа: «АР1.1, лист 7». */
  readonly place: string;
  /** Этаж плана или название из штампа; пусто - подписан только номером. */
  readonly caption: string;
  /** Раздел документа; `null` - не определился, пометки нет. */
  readonly section?: SectionId | null;
  /** Номер ревизии: по нему видно, тот ли это чертёж; `null` - ещё не известен. */
  readonly revision?: string | null;
  readonly status: { readonly label: string; readonly tone: BadgeTone } | null;
  readonly progress: { readonly done: number; readonly total: number };
  readonly onPrevious: (() => void) | null;
  readonly onNext: (() => void) | null;
}

/** Начало строки листа: что открыто, в каком оно состоянии и сколько листов уже проверено. */
export const SheetLead: FC<ISheetLeadProps> = ({
  place,
  caption,
  section = null,
  revision = null,
  status,
  progress,
  onPrevious,
  onNext,
}) => {
  const title = caption === '' ? place : `${place}. ${caption}`;
  return (
    <div className="flex min-w-0 items-center gap-x-[var(--s-4)] gap-y-[var(--s-2)] max-md:flex-wrap">
      <span className="flex flex-none">
        <ToolButton
          label="Предыдущий лист"
          disabled={onPrevious === null}
          onClick={() => onPrevious?.()}
        >
          <IconChevronLeft width={16} height={16} />
        </ToolButton>
        <ToolButton label="Следующий лист" disabled={onNext === null} onClick={() => onNext?.()}>
          <IconChevronRight width={16} height={16} />
        </ToolButton>
      </span>
      <h1 title={title} className="min-w-0 truncate text-md font-semibold">
        {title}
      </h1>
      <SectionMark section={section} />
      {revision !== null && (
        <span className="flex-none text-xs whitespace-nowrap text-muted">ревизия {revision}</span>
      )}
      {status && (
        <StatusBadge tone={status.tone} dot={false}>
          {status.label}
        </StatusBadge>
      )}
      {progress.total > 0 && (
        <span className="tabular flex-none text-xs whitespace-nowrap text-muted">
          проверено {progress.done} из {progress.total}
        </span>
      )}
    </div>
  );
};
