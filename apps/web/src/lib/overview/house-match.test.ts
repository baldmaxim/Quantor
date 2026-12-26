import { describe, expect, it } from 'vitest';

import { matchModelFloors, type IModelFloor } from './house-match';
import { testFloor, testGroup, testSheet } from './test-floors';

const model = (key: string, level: number, page: number, building = 'b1'): IModelFloor => ({
  key,
  level,
  building,
  sheets: [`r1:${page}`],
});

const typical = testSheet(5, 'review');
const group = testGroup([
  testFloor(1, [testSheet(1, 'done')]),
  testFloor(2, [typical]),
  testFloor(3, [typical]),
  testFloor(4, [testSheet(7, 'idle')]),
]);

describe('этажи модели и этажи «Обзора»', () => {
  it('типовой лист раскладывается по этажам снизу вверх', () => {
    const found = matchModelFloors(group, [
      model('c', 6000, 5),
      model('a', 0, 1),
      model('b', 3000, 5),
    ]);
    expect([...(found ?? [])]).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ]);
  });

  it('лишний этаж модели, чужой лист и второй корпус не рисуются', () => {
    const found = matchModelFloors(group, [
      model('a', 0, 1),
      model('b', 3000, 5),
      model('c', 6000, 5),
      model('d', 9000, 5),
      model('x', 0, 99),
      model('y', 3000, 5, 'b2'),
    ]);
    expect([...(found?.keys() ?? [])]).toEqual(['a', 'b', 'c']);
  });

  it('закрыто меньше половины этажей - модели нет', () => {
    expect(matchModelFloors(group, [model('a', 0, 1)])).toBeNull();
    expect(matchModelFloors(group, [])).toBeNull();
  });
});
