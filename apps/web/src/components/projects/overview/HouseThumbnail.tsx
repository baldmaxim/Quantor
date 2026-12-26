'use client';

import type { FC } from 'react';

import { Skeleton } from '@/components/ui';
import { IconBim } from '@/components/ui/icons';
import { houseOf } from '@/lib/overview/floor-groups';
import { houseShape } from '@/lib/overview/house-shape';
import { useThumbnailFloors } from '@/lib/overview/queries';

import { HouseFloors } from './HouseFloors';

interface IHouseThumbnailProps {
  readonly projectId: string;
  /** Карточка на экране, и листы расчёта в проекте есть: без них рисовать нечего. */
  readonly enabled: boolean;
  /** Ещё не ясно, есть ли листы. */
  readonly waiting: boolean;
}

const WIDTH = 320;
const HEIGHT = 300;
/** Больше трёх корпусов на миниатюре не различить: показываются самые высокие. */
const MAX_HOUSES = 3;

/** Миниатюра проекта: та же схема дома, что на «Обзоре». Этажей нет - нейтральный значок. */
export const HouseThumbnail: FC<IHouseThumbnailProps> = ({ projectId, enabled, waiting }) => {
  const floors = useThumbnailFloors(projectId, enabled);

  if (waiting || (enabled && floors.isPending)) {
    return <Skeleton className="h-[60%] w-[36%] rounded-[var(--radius-sm)]" />;
  }
  const groups = floors.data?.groups ?? [];
  if (groups.length === 0) {
    return <IconBim aria-hidden="true" className="size-[48px] text-muted opacity-45" />;
  }

  const largest = [...groups]
    .sort((a, b) => b.floors.length - a.floors.length)
    .slice(0, MAX_HOUSES);
  const shown = groups.filter((group) => largest.includes(group));
  const slot = WIDTH / shown.length;
  const boxOf = (index: number) => ({
    x: index * slot + (shown.length > 1 ? 4 : 0),
    y: 0,
    width: slot - (shown.length > 1 ? 8 : 0),
    height: HEIGHT,
  });
  const tallest = houseShape(largest[0]?.floors.length ?? 1, boxOf(0));

  return (
    <svg
      aria-hidden="true"
      data-testid="house-thumbnail"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className="h-[84%] w-[84%]"
    >
      {shown.map((group, index) => (
        <HouseFloors
          key={group.key}
          shape={houseShape(group.floors.length, boxOf(index), tallest)}
          states={houseOf(group).states}
        />
      ))}
    </svg>
  );
};
