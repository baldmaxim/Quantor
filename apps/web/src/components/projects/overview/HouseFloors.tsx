import type { FC } from 'react';

import { cx } from '@/components/ui';
import type { SheetState } from '@/lib/cad/sheet-state';
import type { IHouseShape } from '@/lib/overview/house-shape';

/** Цвета те же, что у полосы состояний (`SheetStatesBar`) и значков листа. */
export const FLOOR_FILLS: Readonly<Record<SheetState, string>> = {
  done: 'fill-fill-success',
  review: 'fill-fill-warning',
  failed: 'fill-fill-danger',
  running: 'fill-accent',
  idle: 'fill-fill-idle',
};

interface IHouseFloorsProps {
  readonly shape: IHouseShape;
  /** Состояния этажей снизу вверх. */
  readonly states: readonly SheetState[];
  readonly onPick?: (state: SheetState) => void;
}

/** Этажи дома в SVG. Непосчитанный этаж прозрачный: его ещё нет. */
export const HouseFloors: FC<IHouseFloorsProps> = ({ shape, states, onPick }) => (
  <g className="stroke-bg" strokeWidth={shape.step > 9 ? 1.5 : 0.75} strokeLinejoin="round">
    {states.map((state, index) => {
      const { side, front, top } = shape.faces(index);
      const ghost = state === 'idle';
      const last = index === states.length - 1;
      return (
        <g
          key={index}
          data-floor={index}
          data-state={state}
          className={cx(FLOOR_FILLS[state], onPick && 'cursor-pointer')}
          onClick={onPick ? () => onPick(state) : undefined}
        >
          <polygon points={side} fillOpacity={ghost ? 0.4 : 0.95} />
          <polygon points={front} fillOpacity={ghost ? 0.24 : 0.76} />
          {(last || ghost) && <polygon points={top} fillOpacity={ghost ? 0.5 : 0.45} />}
        </g>
      );
    })}
  </g>
);
