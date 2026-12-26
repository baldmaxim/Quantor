import type { FC } from 'react';

import { SheetStatusMark } from '@/components/cad/SheetStatusMark';
import { cx } from '@/components/ui';
import type { SheetState } from '@/lib/cad/sheet-state';
import type { IHouse } from '@/lib/overview/floor-groups';
import { LABEL_HEIGHT, anchorOf, type FloorSpan, type ISize } from '@/lib/overview/house-layout';
import { spreadLabels } from '@/lib/overview/label-layout';
import { sheetStatusOf } from '@/lib/sheet-status';

const BAND_FILLS: Readonly<Record<SheetState, string>> = {
  done: 'bg-fill-success',
  review: 'bg-fill-warning',
  failed: 'bg-fill-danger',
  running: 'bg-accent',
  idle: 'bg-fill-idle',
};

const MIN_LEADER = 24;
/** От первой строки подписи до её середины. */
const LINE_SHIFT = 10;

interface IHouseLabelsProps {
  readonly house: IHouse;
  /** Где этажи стоят на рисунке: у схемы и у модели свои. */
  readonly spans: readonly FloorSpan[];
  readonly barX: number;
  readonly labelX: number;
  readonly labelWidth: number;
  readonly size: ISize;
  readonly onPick: (state: SheetState) => void;
}

/** Полоса состояний вдоль дома и подписи групп этажей; подпись открывает листы группы. */
export const HouseLabels: FC<IHouseLabelsProps> = ({
  house,
  spans,
  barX,
  labelX,
  labelWidth,
  size,
  onPick,
}) => {
  const anchors = house.groups.map(
    ({ anchor }) => anchorOf(spans, anchor.from, anchor.to) ?? size.height / 2,
  );
  // Выноска приходит к первой строке подписи: на неё и ставится середина участка.
  const centers = spreadLabels(
    anchors.map((anchor) => anchor + LINE_SHIFT),
    LABEL_HEIGHT,
    8,
    size.height - 8,
  );

  return (
    <>
      <div aria-hidden="true">
        {house.bands.map((band) => {
          const low = spans[band.from];
          const high = spans[band.to];
          if (!low || !high) return null;
          return (
            <span
              key={`${band.state}-${band.from}`}
              className={cx('absolute w-[4px] rounded-full', BAND_FILLS[band.state])}
              style={{ left: barX, top: high.top, height: Math.max(3, low.bottom - high.top - 2) }}
            />
          );
        })}
        <svg
          className="pointer-events-none absolute inset-0 size-full fill-none stroke-border-control"
          strokeWidth={1}
        >
          {house.groups.map((group, index) =>
            // Этажей группы на рисунке нет - вести выноску некуда; на телефоне подпись стоит вплотную.
            labelX - barX > MIN_LEADER &&
            spans.slice(group.anchor.from, group.anchor.to + 1).some((span) => span !== null) ? (
              <polyline
                key={group.state}
                points={`${barX + 8},${anchors[index]} ${labelX - 6},${(centers[index] ?? 0) - LINE_SHIFT}`}
              />
            ) : null,
          )}
        </svg>
      </div>
      <ul aria-label="Этажи по состоянию листов" className="m-0 list-none p-0">
        {house.groups.map((group, index) => (
          <li key={group.state}>
            <button
              type="button"
              onClick={() => onPick(group.state)}
              title={group.title}
              className="absolute flex cursor-pointer flex-col justify-center rounded-[var(--radius-sm)] text-left hover:text-accent"
              style={{
                left: labelX,
                top: (centers[index] ?? 0) - LABEL_HEIGHT / 2,
                width: labelWidth,
                height: LABEL_HEIGHT,
              }}
            >
              <span className="flex max-w-full items-center gap-[var(--s-3)] text-md font-semibold">
                <SheetStatusMark status={sheetStatusOf(group.state)} />
                <span className="truncate">{group.title}</span>
              </span>
              <span className="max-w-full truncate pl-[calc(8px+var(--s-3))] text-sm text-muted">
                {group.note}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
};
