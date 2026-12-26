/** Дом по этажам в изометрии: только число этажей, без размеров и окон - их по листам не знаем. */

export interface IHouseShape {
  readonly left: number;
  readonly right: number;
  /** Высота этажа на рисунке. */
  readonly step: number;
  /** Низ переднего ребра. */
  readonly base: number;
  /** Точки граней этажа `index` (снизу, с 0) для атрибута `points`. */
  readonly faces: (index: number) => {
    readonly side: string;
    readonly front: string;
    readonly top: string;
  };
  /** Верх и низ этажа у правого ребра: по ним стоит полоса состояний. */
  readonly span: (index: number) => { readonly top: number; readonly bottom: number };
}

interface IHouseBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Доля ширины у торца, наклон торца и фасада. */
const SIDE = 0.28;
const SIDE_SLOPE = 0.34;
const FRONT_SLOPE = 0.2;
const MAX_STEP = 30;
/** Высотка рисуется уже: иначе этажи расплющило бы по ширине. */
const MAX_FLAT = 14;

/** `like` - соседний, самый высокий корпус: тот же размер этажа и та же земля. */
export const houseShape = (floors: number, box: IHouseBox, like?: IHouseShape): IHouseShape => {
  const count = Math.max(1, floors);
  const skewOf = (width: number): number =>
    width * SIDE * SIDE_SLOPE + width * (1 - SIDE) * FRONT_SLOPE;
  let width = box.width;
  let step = Math.min(MAX_STEP, (box.height - skewOf(width)) / count);
  if (width > step * MAX_FLAT) {
    // Ширина в `MAX_FLAT` этажей: решение того же уравнения относительно высоты этажа.
    step = Math.min(MAX_STEP, box.height / (count + skewOf(MAX_FLAT)));
    width = Math.min(box.width, step * MAX_FLAT);
  }
  if (like) {
    step = like.step;
    width = Math.min(box.width, step * MAX_FLAT);
  }
  const sideW = width * SIDE;
  const frontW = width - sideW;
  const sideDrop = sideW * SIDE_SLOPE;
  const frontRise = frontW * FRONT_SLOPE;
  const total = step * count + sideDrop + frontRise;
  const left = box.x + (box.width - width) / 2;
  // Низ переднего ребра; дом стоит посередине отведённой высоты.
  const base = like?.base ?? box.y + (box.height + total) / 2;

  const corners = (level: number) => {
    const y = base - level * step;
    return {
      side: [left, y - sideDrop],
      edge: [left + sideW, y],
      right: [left + width, y - frontRise],
      back: [left + frontW, y - sideDrop - frontRise],
    } as const;
  };
  const text = (points: readonly (readonly [number, number])[]): string =>
    points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

  return {
    left,
    right: left + width,
    step,
    base,
    faces: (index) => {
      const low = corners(index);
      const high = corners(index + 1);
      return {
        side: text([low.side, low.edge, high.edge, high.side]),
        front: text([low.edge, low.right, high.right, high.edge]),
        top: text([high.side, high.edge, high.right, high.back]),
      };
    },
    span: (index) => ({ top: corners(index + 1).right[1], bottom: corners(index).right[1] }),
  };
};
