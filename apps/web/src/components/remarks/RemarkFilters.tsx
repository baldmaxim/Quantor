'use client';

import type { FC } from 'react';

import { cx } from '@/components/ui';
import { REMARK_FILTERS, type RemarkFilter } from '@/lib/cad/remark-list';

interface IRemarkFiltersProps {
  value: RemarkFilter;
  /** Числа у фильтров; `null` - ещё не получены. */
  numbers: Readonly<Record<RemarkFilter, number | null>>;
  onChange: (value: RemarkFilter) => void;
}

export const RemarkFilters: FC<IRemarkFiltersProps> = ({ value, numbers, onChange }) => (
  <div role="group" aria-label="Фильтр замечаний" className="flex flex-wrap gap-[var(--s-3)]">
    {REMARK_FILTERS.map((filter) => {
      const on = filter.value === value;
      const number = numbers[filter.value];
      return (
        <button
          key={filter.value}
          type="button"
          aria-pressed={on}
          onClick={() => onChange(filter.value)}
          className={cx(
            'ctl press h-[var(--h-ctl)] rounded-full border px-[var(--s-5)] text-sm font-medium whitespace-nowrap max-lg:h-[44px]',
            on
              ? 'border-accent bg-accent text-accent-contrast'
              : 'border-border-control bg-surface text-text hover:bg-surface-muted',
          )}
        >
          {number === null ? filter.label : `${filter.label} ${number}`}
        </button>
      );
    })}
  </div>
);
