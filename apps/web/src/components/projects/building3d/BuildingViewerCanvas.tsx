'use client';

import type { CadBuilding3dFloorRead, CadBuilding3dGroupRead } from '@quantor/api-client';
import { useEffect, useMemo, useRef, useState, type FC } from 'react';

import { describeFloor, floorKey } from '@/lib/cad/building3d-geometry';
import { buildViewerPlan } from '@/lib/cad/building-viewer-geometry';
import { readBuildingViewerColors } from '@/lib/cad/building-viewer-colors';
import { buildAllGroupsPlan } from '@/lib/cad/building-viewer-layout';
import { createBuildingViewer, type IBuildingViewer } from '@/lib/cad/building-viewer-scene';
import { prefersReducedMotion } from '@/lib/motion';
import { buildBuildingCalcGroups, type IBuildingCalcItem } from '@/lib/tender/building-calc-layer';
import { useTheme } from '@/lib/theme';

import { useSnapshotUpload } from './useSnapshotUpload';

interface IBuildingViewerCanvasProps {
  readonly floors: readonly CadBuilding3dFloorRead[];
  /** Режим «Весь объект»: группы, расставленные в один ряд; `null` - одно здание. */
  readonly allGroups: readonly CadBuilding3dGroupRead[] | null;
  readonly selectedKey: string | null;
  /** Наведённый этаж (мышь или список): подсвечивается. */
  readonly hoverKey: string | null;
  readonly exploded: boolean;
  readonly showPending: boolean;
  /** Замер по двум точкам вместо выбора этажа. */
  readonly measuring: boolean;
  /** Команда «Вписать»: счётчик, чтобы повторное нажатие не терялось. */
  readonly fitSeq: number;
  /** Геометрия расчётов TENDER по этажам (слой «Расчёты», ADR-0051); нет - слоя нет. */
  readonly calcItems?: readonly IBuildingCalcItem[];
  /** Ключ данных для снимка на главную; `null` - сейчас снимать нельзя. */
  readonly snapshotVersion: string | null;
  readonly onHover: (key: string | null) => void;
  /** Щелчок по этажу - выбрать его; `null` - выбор снят (повторный щелчок по нему или щелчок в пустоту). */
  readonly onSelect: (key: string | null) => void;
  readonly onOpenDetail: (key: string) => void;
  /** Холст создать не удалось (нет WebGL). */
  readonly onError: (message: string) => void;
}

const reducedMotion = (): boolean => prefersReducedMotion();

/**
 * Холст просмотрщика объекта: владеет renderer'ом и освобождает его при размонтировании. Модель
 * пересобирается при смене набора этажей, цвета темы меняются без пересборки, подсветка и
 * разнесение - отдельными эффектами. Подсказка у курсора показывается здесь же.
 */
export const BuildingViewerCanvas: FC<IBuildingViewerCanvasProps> = ({
  floors,
  allGroups,
  selectedKey,
  hoverKey,
  exploded,
  showPending,
  measuring,
  fitSeq,
  calcItems,
  snapshotVersion,
  onHover,
  onSelect,
  onOpenDetail,
  onError,
}) => {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<IBuildingViewer | null>(null);
  const theme = useTheme();
  const plan = useMemo(
    () => (allGroups === null ? buildViewerPlan(floors) : buildAllGroupsPlan(floors, allGroups)),
    [floors, allGroups],
  );
  const pendingVisible =
    showPending &&
    !measuring &&
    plan?.floors.some(
      (spec) => (selectedKey === null || selectedKey === spec.key) && spec.pendingContours?.length,
    );
  const byKey = useMemo(() => new Map(floors.map((floor) => [floorKey(floor), floor])), [floors]);
  const [tip, setTip] = useState<{ key: string; x: number; y: number } | null>(null);

  // Колбэки читаются в момент события: смена пропсов движок не пересоздаёт.
  const handlers = useRef({ onHover, onSelect, onOpenDetail, onError });
  const state = useRef({ selectedKey, hoverKey, exploded, showPending });
  useEffect(() => {
    handlers.current = { onHover, onSelect, onOpenDetail, onError };
    state.current = { selectedKey, hoverKey, exploded, showPending };
  });

  useEffect(() => {
    const element = host.current;
    if (element === null) return undefined;
    try {
      view.current = createBuildingViewer(element, {
        reducedMotion: reducedMotion(),
        onHover: (key, anchor) => {
          handlers.current.onHover(key);
          setTip(key !== null && anchor !== null ? { key, ...anchor } : null);
        },
        onSelect: (key) => handlers.current.onSelect(key),
        onOpenDetail: (key) => handlers.current.onOpenDetail(key),
      });
    } catch {
      handlers.current.onError('Не удалось запустить 3D: в браузере недоступен WebGL.');
      return undefined;
    }
    return () => {
      view.current?.dispose();
      view.current = null;
    };
  }, []);

  // Модель: только при смене данных; тема красит заново, не сбрасывая камеру.
  useEffect(() => {
    const current = view.current;
    if (current === null) return;
    current.setPlan(plan, readBuildingViewerColors());
    current.setStyle(state.current.selectedKey, state.current.hoverKey, state.current.showPending);
    current.setExploded(state.current.exploded);
  }, [plan]);

  useEffect(() => {
    view.current?.setColors(readBuildingViewerColors());
  }, [theme]);

  // Расчёты TENDER: после модели (эффект выше), разнос этажей двигает их вместе с этажом.
  useEffect(() => {
    if (plan === null || calcItems === undefined || calcItems.length === 0) return undefined;
    const built = buildBuildingCalcGroups(plan, calcItems);
    view.current?.setCalcGroups(built.groups);
    return () => {
      view.current?.setCalcGroups(null);
      built.dispose();
    };
  }, [plan, calcItems, theme]);

  useEffect(() => {
    view.current?.setStyle(selectedKey, hoverKey, showPending);
  }, [selectedKey, hoverKey, showPending]);

  useEffect(() => {
    view.current?.setExploded(exploded);
  }, [exploded]);

  useEffect(() => {
    view.current?.setMeasuring(measuring);
  }, [measuring]);

  useEffect(() => {
    if (fitSeq > 0) view.current?.fit();
  }, [fitSeq]);

  useSnapshotUpload(view, snapshotVersion === null ? null : { version: snapshotVersion });

  const tipFloor = tip ? (byKey.get(tip.key) ?? null) : null;

  return (
    <>
      <div
        ref={host}
        role="img"
        aria-label="Здание: этажи в объёме. Вращение - перетаскиванием, масштаб - колесом или щипком. Щелчок по этажу выбирает его, повторный щелчок или Esc снимает выбор"
        className="relative h-full w-full cursor-grab overflow-hidden active:cursor-grabbing"
      />
      {pendingVisible && (
        <span className="pointer-events-none absolute bottom-[var(--s-3)] left-1/2 inline-flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-[var(--s-2)] rounded-full border border-border bg-surface-raised px-[var(--s-3)] py-[var(--s-1)] text-xs text-text">
          <span
            aria-hidden="true"
            className="h-2 w-4 rounded-sm border-2 border-[var(--site-thickening)]"
          />
          Контуры стен без высоты
        </span>
      )}
      {tipFloor && tip && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-10 max-w-[220px] rounded-[var(--radius-sm)] border border-border bg-surface px-[var(--s-3)] py-[var(--s-2)] text-xs text-text"
          style={{ left: Math.max(0, tip.x + 12), top: Math.max(0, tip.y + 12) }}
        >
          {describeFloor(tipFloor)}
        </div>
      )}
    </>
  );
};
