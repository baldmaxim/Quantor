import { houseShape, type IHouseShape } from './house-shape';

/** Место каждого блока дома на «Обзоре» в пикселях: рисунок, полоса состояний, подписи. */

export interface ISize {
  readonly width: number;
  readonly height: number;
}

/** Этаж по высоте рисунка; `null` - на рисунке его нет. */
export type FloorSpan = { readonly top: number; readonly bottom: number } | null;

export interface IHouseLayout {
  readonly shape: IHouseShape;
  readonly spans: readonly FloorSpan[];
  readonly barX: number;
  readonly labelX: number;
  readonly labelWidth: number;
}

/** Подпись - кнопка: ниже 44 пикселей в неё не попасть пальцем. */
export const LABEL_HEIGHT = 46;
/** От дома до полосы, от полосы до подписи. */
const BAR_GAP = 20;
const LABEL_GAP = 40;
const MAX_HOUSE = 380;

const padOf = (width: number): number => (width >= 520 ? 40 : 16);

const labelWidthOf = (width: number): number =>
  width < 520 ? 178 : Math.min(230, Math.max(190, width * 0.34));

/** Сколько места справа от дома занимают полоса и подписи. */
const sideOf = (width: number) => {
  const compact = width < 520;
  const labelWidth = labelWidthOf(width);
  const barGap = compact ? 12 : BAR_GAP;
  const labelGap = compact ? 14 : LABEL_GAP;
  return { labelWidth, barGap, labelGap, total: barGap + labelGap + labelWidth };
};

export const houseLayout = ({ width, height }: ISize, floors: number): IHouseLayout => {
  const pad = padOf(width);
  const side = sideOf(width);
  const room = Math.max(60, Math.min(MAX_HOUSE, width - pad * 2 - side.total));
  const box = { x: 0, y: pad, width: room, height: Math.max(60, height - pad * 2) };
  const drawn = houseShape(floors, box);
  // Дом, полоса и подписи стоят посередине как одно целое.
  const left = Math.max(pad, (width - (drawn.right - drawn.left) - side.total) / 2);
  const shape = houseShape(floors, { ...box, x: left - drawn.left });
  return {
    shape,
    spans: Array.from({ length: floors }, (_, index) => shape.span(index)),
    barX: shape.right + side.barGap,
    labelX: shape.right + side.barGap + side.labelGap,
    labelWidth: side.labelWidth,
  };
};

/** Холст модели: всё место, кроме подписей. */
export const modelBox = ({ width, height }: ISize): ISize => ({
  width: Math.max(60, width - padOf(width) * 2 - sideOf(width).total),
  height,
});

interface IModelLayout extends Omit<IHouseLayout, 'shape'> {
  /** Сдвиг холста, чтобы дом с подписями стоял посередине. */
  readonly left: number;
}

export const modelLayout = (
  { width }: ISize,
  frame: { readonly left: number; readonly right: number; readonly spans: readonly FloorSpan[] },
): IModelLayout => {
  const side = sideOf(width);
  const left = (width - (frame.right - frame.left) - side.total) / 2 - frame.left;
  const right = left + frame.right;
  return {
    left,
    spans: frame.spans,
    barX: right + side.barGap,
    labelX: right + side.barGap + side.labelGap,
    labelWidth: side.labelWidth,
  };
};

/** Середина участка этажей; этажей нет на рисунке - край соседнего с ними этажа. */
export const anchorOf = (spans: readonly FloorSpan[], from: number, to: number): number | null => {
  const own = spans.slice(from, to + 1).filter((span) => span !== null);
  if (own.length > 0) {
    return (
      (Math.min(...own.map((span) => span.top)) + Math.max(...own.map((span) => span.bottom))) / 2
    );
  }
  for (let below = from - 1; below >= 0; below -= 1) {
    const span = spans[below];
    if (span) return span.top;
  }
  return spans.find((span) => span !== null)?.bottom ?? null;
};
