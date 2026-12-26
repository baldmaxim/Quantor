import type { FC } from 'react';

import type { SiteTone } from '@/lib/cad/building-viewer-colors';
import type { BuildingKind } from '@/lib/cad/building-kinds';

import { BuildingCalcRows } from './BuildingCalcRows';
import { ModelColors } from './ModelColors';
import { Check } from './shell/Check';
import { PanelGroup } from './shell/PanelGroup';
import type { IBuildingCalc } from './useBuildingCalc';

const KINDS: readonly (readonly [BuildingKind, string])[] = [
  ['monolith', 'Стены и колонны'],
  ['masonry', 'Кладка и перегородки'],
  ['windows', 'Окна'],
];

interface IBuildingLayersProps {
  readonly off: ReadonlySet<BuildingKind>;
  readonly onOff: (next: ReadonlySet<BuildingKind>) => void;
  readonly exploded: boolean;
  /** Замер идёт по собранному зданию: разнесённые этажи дали бы неверное расстояние. */
  readonly explodeDisabled: boolean;
  readonly onExploded: (exploded: boolean) => void;
  readonly calc: Pick<IBuildingCalc, 'available' | 'rows' | 'onToggle'>;
  readonly tones: readonly SiteTone[];
}

/** «Конструкции»: что видно на модели по листам, разнесение этажей, расчёты TENDER и цвета. */
export const BuildingLayers: FC<IBuildingLayersProps> = ({
  off,
  onOff,
  exploded,
  explodeDisabled,
  onExploded,
  calc,
  tones,
}) => (
  <div className="divide-y divide-border">
    <PanelGroup title="Показать">
      {KINDS.map(([kind, title]) => (
        <Check
          key={kind}
          checked={!off.has(kind)}
          onChange={(checked) => {
            const next = new Set(off);
            if (checked) next.delete(kind);
            else next.add(kind);
            onOff(next);
          }}
        >
          {title}
        </Check>
      ))}
    </PanelGroup>
    <PanelGroup title="Вид">
      <Check checked={exploded} disabled={explodeDisabled} onChange={onExploded}>
        Разнести этажи
      </Check>
    </PanelGroup>
    {calc.available && (
      <PanelGroup title="Расчёты TENDER">
        <BuildingCalcRows rows={calc.rows} onToggle={calc.onToggle} />
      </PanelGroup>
    )}
    {tones.length > 0 && (
      <div className="px-[var(--s-5)] py-[var(--s-4)] text-xs">
        <ModelColors tones={tones} />
      </div>
    )}
  </div>
);
