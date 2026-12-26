import type { CadFloorGroupRead } from '@quantor/api-client';

import { sheetKey } from './floor-groups';

/** Этаж модели здания: по каким листам построен и на какой высоте стоит. */
export interface IModelFloor {
  readonly key: string;
  readonly sheets: readonly string[];
  /** Здание модели: этажи одного листа бывают у двух корпусов. */
  readonly building: string;
  readonly level: number;
}

/**
 * Какой этаж «Обзора» (номер в группе, снизу) показывает этаж модели. Связь - по листу, а типовой лист
 * стоит на нескольких этажах: его этажи сопоставляются по порядку снизу вверх. Лишние этажи модели
 * отбрасываются. `null` - модель закрывает меньше половины этажей: по ней дом не узнать, нужна схема.
 */
export const matchModelFloors = (
  group: Pick<CadFloorGroupRead, 'floors'>,
  model: readonly IModelFloor[],
): ReadonlyMap<string, number> | null => {
  const indexes = new Map<string, number[]>();
  group.floors.forEach((floor, index) => {
    for (const key of new Set(floor.sheets.map(sheetKey))) {
      indexes.set(key, [...(indexes.get(key) ?? []), index]);
    }
  });

  const known = model.filter((floor) => floor.sheets.some((key) => indexes.has(key)));
  const sizes = new Map<string, number>();
  for (const { building } of known) sizes.set(building, (sizes.get(building) ?? 0) + 1);
  const building = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0];

  const taken = new Set<number>();
  const matched = new Map<string, number>();
  for (const floor of known
    .filter((item) => item.building === building)
    .sort((a, b) => a.level - b.level)) {
    const index = floor.sheets
      .flatMap((key) => indexes.get(key) ?? [])
      .sort((a, b) => a - b)
      .find((at) => !taken.has(at));
    if (index === undefined) continue;
    taken.add(index);
    matched.set(floor.key, index);
  }
  return matched.size > 0 && matched.size * 2 >= group.floors.length ? matched : null;
};
