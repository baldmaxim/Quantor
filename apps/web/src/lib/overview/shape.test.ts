import { describe, expect, it } from 'vitest';

import { anchorOf, houseLayout, modelBox, modelLayout } from './house-layout';
import { houseShape } from './house-shape';
import { spreadLabels } from './label-layout';

const BOX = { x: 10, y: 20, width: 200, height: 400 };

const numbers = (points: string): readonly (readonly [number, number])[] =>
  points.split(' ').map((pair) => pair.split(',').map(Number) as [number, number]);

describe('рисунок дома', () => {
  it.each([1, 5, 24, 60])('%d этажей помещаются в отведённое место', (count) => {
    const shape = houseShape(count, BOX);
    for (const index of [0, count - 1]) {
      const { side, front, top } = shape.faces(index);
      for (const [x, y] of [side, front, top].flatMap(numbers)) {
        expect(x).toBeGreaterThanOrEqual(BOX.x - 0.1);
        expect(x).toBeLessThanOrEqual(BOX.x + BOX.width + 0.1);
        expect(y).toBeGreaterThanOrEqual(BOX.y - 0.1);
        expect(y).toBeLessThanOrEqual(BOX.y + BOX.height + 0.1);
      }
    }
  });

  it('этажи стоят друг на друге без зазора', () => {
    const shape = houseShape(10, BOX);
    expect(shape.span(3).top).toBeCloseTo(shape.span(4).bottom);
  });
});

describe('подписи рядом с домом', () => {
  it('не накладываются и не выходят за края', () => {
    expect(spreadLabels([10, 12, 200], 40, 0, 220)).toEqual([20, 60, 200]);
    expect(spreadLabels([190, 195, 199], 40, 0, 200)).toEqual([100, 140, 180]);
  });
});

describe('место дома и подписей', () => {
  const SIZES = [
    { width: 360, height: 340 },
    { width: 390, height: 340 },
    { width: 574, height: 660 },
    { width: 808, height: 800 },
  ];

  it.each(SIZES)('всё помещается: $width × $height', (size) => {
    const layout = houseLayout(size, 25);
    expect(layout.shape.left).toBeGreaterThanOrEqual(0);
    expect(layout.labelX).toBeGreaterThan(layout.barX);
    expect(layout.labelX + layout.labelWidth).toBeLessThanOrEqual(size.width);
  });

  it.each(SIZES)('модель не заходит на подписи: $width × $height', (size) => {
    const canvas = modelBox(size);
    const layout = modelLayout(size, { left: 0, right: canvas.width, spans: [] });
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.labelX + layout.labelWidth).toBeLessThanOrEqual(size.width);
  });

  it('этажей группы на рисунке нет - подпись стоит у края соседних', () => {
    const spans = [null, { top: 50, bottom: 60 }, { top: 40, bottom: 50 }, null];
    expect(anchorOf(spans, 1, 2)).toBe(50);
    expect(anchorOf(spans, 3, 3)).toBe(40);
    expect(anchorOf(spans, 0, 0)).toBe(60);
    expect(anchorOf([null], 0, 0)).toBeNull();
  });
});
