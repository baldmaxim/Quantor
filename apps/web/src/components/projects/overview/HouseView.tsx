'use client';

import type { CadFloorGroupRead } from '@quantor/api-client';
import dynamic from 'next/dynamic';
import { useMemo, useState, type FC } from 'react';

import type { SheetState } from '@/lib/cad/sheet-state';
import { houseOf } from '@/lib/overview/floor-groups';
import { houseLayout, modelBox, modelLayout } from '@/lib/overview/house-layout';
import type { IHouseFrame } from '@/lib/overview/house-scene';
import { useElementSize } from '@/lib/overview/use-element-size';
import { useIdle } from '@/lib/overview/use-idle';
import { useCompact } from '@/lib/use-compact';

import { HouseFloors } from './HouseFloors';
import { HouseLabels } from './HouseLabels';
import type { IHouseModelProps } from './HouseModel';
import { SheetsDialog } from './SheetsDialog';

/** `three` грузится отдельно и только здесь: телефону и проекту без модели он не нужен. */
const HouseModel = dynamic<IHouseModelProps>(
  () => import('./HouseModel').then((module) => module.HouseModel),
  { ssr: false },
);

interface IHouseViewProps {
  readonly projectId: string;
  readonly group: CadFloorGroupRead;
}

/**
 * Дом корпуса: этажи цветом состояния листов, рядом подписи групп. Сначала схема, а на широком экране
 * после основного содержимого её сменяет модель «Здания», если она есть.
 */
export const HouseView: FC<IHouseViewProps> = ({ projectId, group }) => {
  const [box, size] = useElementSize<HTMLDivElement>();
  const [picked, setPicked] = useState<SheetState | null>(null);
  const [frame, setFrame] = useState<IHouseFrame | null>(null);
  const compact = useCompact();
  const idle = useIdle();

  const house = useMemo(() => houseOf(group), [group]);
  const canvas = useMemo(() => size && modelBox(size), [size]);
  const scheme = size && houseLayout(size, group.floors.length);
  const model = size && frame ? modelLayout(size, frame) : null;
  const layout = model ?? scheme;
  const chosen = house.groups.find((item) => item.state === picked) ?? null;

  return (
    <>
      <div ref={box} className="relative min-h-0 flex-1 overflow-hidden">
        {scheme && model === null && (
          <svg aria-hidden="true" data-testid="house-scheme" className="absolute inset-0 size-full">
            <HouseFloors shape={scheme.shape} states={house.states} onPick={setPicked} />
          </svg>
        )}
        {!compact && idle && canvas && (
          <div
            className="absolute top-0"
            // Пока модели нет, холст пуст и лежит под схемой: щелчки достаются ей.
            style={{
              ...canvas,
              left: model?.left ?? 0,
              pointerEvents: model ? undefined : 'none',
            }}
          >
            <HouseModel
              projectId={projectId}
              group={group}
              states={house.states}
              size={canvas}
              onFrame={setFrame}
              onPick={setPicked}
            />
          </div>
        )}
        {size && layout && (
          <HouseLabels
            house={house}
            spans={layout.spans}
            barX={layout.barX}
            labelX={layout.labelX}
            labelWidth={layout.labelWidth}
            size={size}
            onPick={setPicked}
          />
        )}
      </div>
      {/* Место подписи занято и у модели: дом не прыгает при смене. */}
      <p className="m-0 min-h-[18px] flex-none px-[var(--s-5)] pb-[var(--s-5)] text-center text-xs text-muted">
        {model ? 'Модель по посчитанным листам' : 'Схема по этажам'}
      </p>
      <SheetsDialog
        projectId={projectId}
        title={chosen?.title ?? ''}
        sheets={chosen?.sheets ?? null}
        onClose={() => setPicked(null)}
      />
    </>
  );
};
