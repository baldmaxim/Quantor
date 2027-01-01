'use client';

import type { CadBuilding3dFloorRead } from '@quantor/api-client';
import { useMemo, useState } from 'react';

import type { FacadeKind } from '@/lib/cad/building-kinds';
import { facadeShells, type FacadeShellsByFloor } from '@/lib/cad/facade-shell';
import {
  useFacadeBindings,
  useActiveFacadeViews,
  useFacadesV2Enabled,
} from '@/lib/cad/facades-v2-queries';

export interface IBuildingFacades {
  /** Флаг оболочки фасада включён: группа слоёв видна. */
  readonly available: boolean;
  readonly on: ReadonlySet<FacadeKind>;
  readonly onOn: (next: ReadonlySet<FacadeKind>) => void;
  readonly shells: FacadeShellsByFloor;
  /** Загрузка, отказ или пустой результат; `null` - говорить не о чем. */
  readonly note: string | null;
}

const NOTHING_ON: ReadonlySet<FacadeKind> = new Set();

/** По первому включению слоя получаем виды действующих томов, в том числе без легенды. */
export const useBuildingFacades = (
  projectId: string,
  floors: readonly CadBuilding3dFloorRead[],
): IBuildingFacades => {
  const available = useFacadesV2Enabled();
  const [on, setOn] = useState(NOTHING_ON);
  const wanted = available && on.size > 0;

  const views = useActiveFacadeViews(projectId, wanted);
  const hasElements = views.data?.some(
    (view) =>
      view.elements_v2?.some((element) => element.status !== 'rejected') ||
      (view.scale_status === 'fitted' && view.windows.length > 0),
  );
  const bindings = useFacadeBindings(projectId, null, wanted && Boolean(hasElements));

  const shells = useMemo(
    () => facadeShells(views.data ?? [], bindings.data ?? [], floors),
    [views.data, bindings.data, floors],
  );

  let note: string | null = null;
  if (wanted) {
    if (views.isError || bindings.isError) {
      note = 'Фасады загружены не полностью: часть оболочки не показана';
    } else if (views.isLoading || bindings.isLoading) {
      note = 'Загружаем фасады…';
    } else if (views.data?.length && !hasElements) {
      note = 'Откройте вкладку «Фасады», чтобы посмотреть виды по листам';
    } else if (shells.size === 0) {
      note = 'Элементов фасада, привязанных к этим этажам, нет';
    }
  }
  return { available, on, onOn: setOn, shells, note };
};
