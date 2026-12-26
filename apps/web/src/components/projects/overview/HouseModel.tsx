'use client';

import type { CadFloorGroupRead } from '@quantor/api-client';
import { useEffect, useMemo, useRef, useState, type FC } from 'react';

import { useCadBuilding3dWalls } from '@/lib/cad/building3d-queries';
import type { SheetState } from '@/lib/cad/sheet-state';
import { useBuildingMasks } from '@/lib/cad/useBuildingMasks';
import { sheetKey } from '@/lib/overview/floor-groups';
import type { ISize } from '@/lib/overview/house-layout';
import { createHouseScene, type IHouseFrame, type IHouseScene } from '@/lib/overview/house-scene';
import { houseFromMasks, houseFromPlans } from '@/lib/overview/house-source';
import { useTheme } from '@/lib/theme';

export interface IHouseModelProps {
  readonly projectId: string;
  readonly group: CadFloorGroupRead;
  /** Состояния этажей группы снизу вверх. */
  readonly states: readonly SheetState[];
  readonly size: ISize;
  readonly onFrame: (frame: IHouseFrame | null) => void;
  readonly onPick: (state: SheetState) => void;
}

const structureOf = (group: CadFloorGroupRead): string =>
  group.floors.map((floor) => floor.sheets.map(sheetKey).join()).join('|');

/** Модель «Здания» неподвижным кадром. Нет модели или WebGL - ничего не рисует, остаётся схема. */
export const HouseModel: FC<IHouseModelProps> = ({
  projectId,
  group: latest,
  states,
  size,
  onFrame,
  onPick,
}) => {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<IHouseScene | null>(null);
  const theme = useTheme();
  // Опрос меняет состояния листов, а не этажи: сцена собирается заново только при новых этажах.
  const [group, setGroup] = useState(latest);
  if (group !== latest && structureOf(group) !== structureOf(latest)) setGroup(latest);

  const walls = useCadBuilding3dWalls(projectId);
  const plans = useMemo(
    () => (walls.data ? houseFromPlans(group, walls.data.floors) : null),
    [group, walls.data],
  );
  // Листы КР - запасной источник: по планам АР дома ещё нет.
  const masks = useBuildingMasks(projectId, !walls.isPending && plans === null);
  const site = masks.data?.site;
  const source = useMemo(
    () => plans ?? (site ? houseFromMasks(group, site) : null),
    [group, plans, site],
  );

  useEffect(() => {
    const node = host.current;
    if (source === null || node === null) return;
    let made: IHouseScene;
    try {
      made = createHouseScene(source, group.floors.length);
    } catch {
      // WebGL недоступен: на месте модели остаётся схема.
      return;
    }
    node.append(made.canvas);
    scene.current = made;
    return () => {
      made.dispose();
      scene.current = null;
      onFrame(null);
    };
  }, [group.floors.length, onFrame, source]);

  useEffect(() => {
    if (scene.current) onFrame(scene.current.render(size, states));
    // Новая сцена (`source`) и тема в расчёте не участвуют, но кадр при их смене нужен новый.
  }, [onFrame, size, source, states, theme]);

  return (
    <div
      ref={host}
      aria-hidden="true"
      data-testid="house-model"
      className="size-full cursor-pointer"
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        const index =
          scene.current?.floorAt(event.clientX - box.left, event.clientY - box.top) ?? null;
        const state = index === null ? undefined : states[index];
        if (state) onPick(state);
      }}
    />
  );
};
