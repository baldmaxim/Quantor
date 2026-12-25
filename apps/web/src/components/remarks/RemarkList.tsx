'use client';

import type { CadRemarkListItem } from '@quantor/api-client';
import type { FC } from 'react';

import { cx } from '@/components/ui';
import { remarkRef } from '@/lib/cad/remark-list';
import { remarkState, remarkTypeLabel } from '@/lib/cad/remarks';

import { RemarkStateTag } from './RemarkStateTag';

interface IRemarkListProps {
  items: readonly CadRemarkListItem[];
  /** `?remark=` выбранного замечания. */
  selected: string | null;
  onSelect: (item: CadRemarkListItem) => void;
}

export const RemarkList: FC<IRemarkListProps> = ({ items, selected, onSelect }) => (
  <ul className="m-0 list-none p-0">
    {items.map((item) => {
      const active = remarkRef(item) === selected;
      return (
        <li key={remarkRef(item)} className="border-b border-border">
          <button
            type="button"
            aria-current={active ? 'true' : undefined}
            onClick={() => onSelect(item)}
            className={cx(
              'flex min-h-[44px] w-full min-w-0 flex-col gap-[var(--s-2)] px-[var(--s-6)] py-[var(--s-5)] text-left [overflow-wrap:anywhere] max-md:px-[var(--s-5)]',
              active ? 'bg-accent-soft' : 'hover:bg-surface-muted',
            )}
          >
            <span className="line-clamp-2 text-sm font-semibold">
              {item.comment || remarkTypeLabel(item.type)}
            </span>
            <span className="flex flex-wrap items-center gap-x-[var(--s-4)] gap-y-[var(--s-2)] text-xs text-muted">
              <RemarkStateTag state={remarkState(item)} />
              <span>
                {item.document}, {item.sheet_label}
              </span>
              <span>{item.assignee?.name ?? 'Без исполнителя'}</span>
              {item.comments_count > 0 && <span>Ответов: {item.comments_count}</span>}
            </span>
          </button>
        </li>
      );
    })}
  </ul>
);
