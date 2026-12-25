import type { FC } from 'react';

import { Button } from '@/components/ui';
import { formatElevation } from '@/lib/cad/building3d-geometry';
import type { ISheetStorey } from '@/lib/cad/sheet-building';
import { cubicMetres, sheetName, squareMetres } from '@/lib/cad/sheet-building-text';

interface ISheetBuildingStoreyProps {
  readonly storey: ISheetStorey;
  readonly volumeName: string;
  readonly onOpen: () => void;
  readonly onClear: () => void;
}

const SLABS_SHOWN = 3;

const heights = (storey: ISheetStorey): string => {
  const low = storey.verticals.reduce((value, item) => Math.min(value, item.heightMm), Infinity);
  const high = storey.verticals.reduce((value, item) => Math.max(value, item.heightMm), 0);
  return low === high ? `высота ${low} мм` : `высота ${low}–${high} мм`;
};

/** Выбранный на модели этаж вида: что построено, по какому листу. Числа - из ответа сервера. */
export const SheetBuildingStorey: FC<ISheetBuildingStoreyProps> = ({
  storey,
  volumeName,
  onOpen,
  onClear,
}) => (
  <div
    role="region"
    aria-label="Выбранный этаж"
    className="scroll-area relative z-10 max-h-[30dvh] shrink-0 border-t border-border bg-surface px-4 py-2 text-xs"
  >
    <p className="text-sm font-medium [overflow-wrap:anywhere]">
      {volumeName} · {storey.floor === null ? 'номер этажа не определён' : `этаж ${storey.floor}`} ·{' '}
      {formatElevation(storey.topMm)} м
    </p>
    {storey.title && <p className="text-muted [overflow-wrap:anywhere]">{storey.title}</p>}
    {storey.frameNote && <p className="text-muted [overflow-wrap:anywhere]">{storey.frameNote}</p>}
    <p className="tabular mt-1">
      {storey.slabs.slice(0, SLABS_SHOWN).map((slab, index) => (
        <span key={index} className="block">
          {slab.kind === 'foundation' ? 'Фундамент' : 'Плита'} {slab.thicknessMm} мм ·{' '}
          {squareMetres(slab.areaM2)} · {cubicMetres(slab.volumeM3)}
          {slab.repeatedM2 !== null &&
            ` · ${squareMetres(slab.repeatedM2)} посчитано на другом листе`}
        </span>
      ))}
      {storey.slabs.length > SLABS_SHOWN && (
        <span className="block">И ещё плит: {storey.slabs.length - SLABS_SHOWN}</span>
      )}
      {storey.slabs.length === 0 && <span className="block">Плиты в модели нет</span>}
      <span className="block">
        {storey.verticals.length > 0
          ? `Стены и колонны: ${storey.verticals.length}, ${heights(storey)}`
          : 'Стен и колонн в модели нет'}
      </span>
    </p>
    <div className="mt-1 flex flex-wrap gap-2">
      <Button onClick={onOpen}>Открыть: {sheetName(storey.view)}</Button>
      <Button variant="ghost" onClick={onClear}>
        Снять выбор
      </Button>
    </div>
  </div>
);
