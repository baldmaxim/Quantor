import type {
  CadBuilding3dFloorRead,
  CadFloorGroupRead,
  CadMaskSiteRead,
} from '@quantor/api-client';

import { floorKey } from '@/lib/cad/building3d-geometry';
import { buildViewerPlan, type SceneFloor } from '@/lib/cad/building-viewer-geometry';
import { siteKey, sitePlan } from '@/lib/cad/mask-site';

import { matchModelFloors } from './house-match';

/** Этажи модели «Здания» для дома на «Обзоре» и номер этажа группы у каждого. */
export interface IHouseSource {
  readonly floors: readonly SceneFloor[];
  readonly indexes: ReadonlyMap<string, number>;
}

/** Модель по планам АР: стены и плиты посчитанных листов. */
export const houseFromPlans = (
  group: CadFloorGroupRead,
  floors: readonly CadBuilding3dFloorRead[],
): IHouseSource | null => {
  const indexes = matchModelFloors(
    group,
    floors.map((floor) => ({
      key: floorKey(floor),
      sheets: [`${floor.revision_id}:${floor.page_index}`],
      building: floor.group_key,
      level: floor.base_z_mm,
    })),
  );
  if (indexes === null) return null;
  const plan = buildViewerPlan(floors.filter((floor) => indexes.has(floorKey(floor))));
  return plan && { floors: plan.floors, indexes };
};

/** Страница PDF (с 0) из вида маски «страница.вид», где страница с 1. */
const sheetOfView = (site: CadMaskSiteRead, view: string | null): readonly string[] =>
  view === null ? [] : [`${site.revision_id}:${Number(view.split('.')[0]) - 1}`];

/** Модель по листам КР: контуры плит и стен. */
export const houseFromMasks = (
  group: CadFloorGroupRead,
  site: CadMaskSiteRead,
): IHouseSource | null => {
  const indexes = matchModelFloors(
    group,
    site.levels.map((level) => ({
      key: siteKey(level),
      sheets: [
        ...sheetOfView(site, level.slab_view),
        ...sheetOfView(site, level.vertical_view ?? null),
      ],
      building: level.grid ?? '',
      level: level.top_mm,
    })),
  );
  if (indexes === null) return null;
  const plan = sitePlan(site, 'all', 'both', [...indexes.keys()]);
  return plan && { floors: plan.floors, indexes };
};
