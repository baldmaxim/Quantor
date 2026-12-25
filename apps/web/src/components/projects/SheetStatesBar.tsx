import type { FC } from 'react';

import { cx } from '@/components/ui';
import type { IProgressSegment, ProgressKey } from '@/lib/project-progress';

/** Цвет состояния листа: полоса и квадраты под ней. */
export const PROGRESS_FILLS: Readonly<Record<ProgressKey, string>> = {
  done: 'bg-success',
  review: 'bg-warning',
  failed: 'bg-danger',
  running: 'bg-accent',
  idle: 'bg-border-strong',
};

interface ISheetStatesBarProps {
  readonly segments: readonly IProgressSegment[];
  /** Высота и скругление. */
  readonly className: string;
}

/** Полоса листов по состояниям: ширина части - доля листов. */
export const SheetStatesBar: FC<ISheetStatesBarProps> = ({ segments, className }) => (
  <div
    role="img"
    aria-label={segments.map((segment) => `${segment.label}: ${segment.count}`).join(', ')}
    className={cx('flex gap-[3px] overflow-hidden', className)}
  >
    {segments
      .filter((segment) => segment.count > 0)
      .map((segment) => (
        <span
          key={segment.key}
          data-segment={segment.key}
          className={cx('min-w-[3px] basis-0', PROGRESS_FILLS[segment.key])}
          // Доля зависит от данных: классом не задать.
          style={{ flexGrow: segment.count }}
        />
      ))}
  </div>
);
