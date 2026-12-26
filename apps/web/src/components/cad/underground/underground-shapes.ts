/** Участки и стыки на листе: фигуры существующего слоя обмера и подписи точек. */

import type { NormalizedPoint } from '@/lib/viewer/coordinates';
import {
  drawMeasurements,
  measurementsTouch,
  type MeasurementOverlayState,
  type OverlayMeasurement,
} from '@/lib/viewer/measurement-overlay';
import type { NormalizedBounds } from '@/lib/viewer/spatial-index';
import type { LayerPainter } from '@/lib/viewer/viewport-layer';

import { sameSheet, type IDrawn, type Joint, type Part, type Point, type SheetRef } from './types';

/** Обводка открытой формы: её вершины тянут мышью. */
export const DRAFT_ID = 'draft';

export interface IPlanLabel {
  readonly key: string;
  readonly point: Point;
  readonly text: string;
}

export const toPoints = (points: readonly Point[]): NormalizedPoint[] =>
  points.map(([x, y]) => ({ x, y }));

const colorOf = (part: Part): string => {
  if (part.decision === 'excluded') return 'excluded';
  if (part.area_m2 === null) return 'problem';
  return part.decision === 'accepted' ? 'accepted' : 'unreviewed';
};

/** Фигуры листа. Правят участок - вместо сохранённого рисуется черновик. */
export const sheetShapes = (
  parts: readonly Part[],
  sheet: SheetRef | null,
  editedId: string | null,
  draft: { readonly drawn: IDrawn; readonly closed: boolean } | null,
): OverlayMeasurement[] => {
  const shapes = parts
    .filter((part) => part.id !== editedId && sameSheet(part.sheet, sheet))
    .map((part): OverlayMeasurement => ({
      id: part.id,
      geometryType: part.kind === 'slab' ? 'polygon' : 'polyline',
      points: toPoints(part.points),
      colorKey: colorOf(part),
    }));
  // Плита - первой: участки вдоль её контура лежат поверх.
  shapes.sort(
    (first, second) =>
      Number(second.geometryType === 'polygon') - Number(first.geometryType === 'polygon'),
  );
  if (draft !== null && sameSheet(draft.drawn.sheet, sheet)) {
    shapes.push({
      id: DRAFT_ID,
      geometryType: draft.closed ? 'polygon' : 'polyline',
      points: toPoints(draft.drawn.points),
      colorKey: 'draft',
    });
  }
  return shapes;
};

/** Стык на листе; у нового, ещё не сохранённого, сторон может не быть. */
export interface IJointLines {
  readonly first: Joint['first'] | null;
  readonly second: Joint['second'] | null;
  readonly keep?: Point | null;
}

/** Линии стыков листа и точки на них: на обоих листах точка 1 - одно и то же место объекта. */
export const jointShapes = (
  joints: readonly IJointLines[],
  sheet: SheetRef | null,
): { readonly shapes: OverlayMeasurement[]; readonly labels: IPlanLabel[] } => {
  const shapes: OverlayMeasurement[] = [];
  const labels: IPlanLabel[] = [];
  joints.forEach((joint, index) => {
    for (const side of [joint.first, joint.second]) {
      if (!side?.line || !sameSheet(side, sheet)) continue;
      const id = `joint-${index}`;
      shapes.push({
        id,
        geometryType: 'line',
        points: toPoints(side.line),
        colorKey: 'joint',
      });
      side.line.forEach((point, at) => {
        labels.push({ key: `${id}-${at}`, point, text: String(at + 1) });
      });
    }
    if (joint.keep && sameSheet(joint.first, sheet)) {
      labels.push({ key: `joint-${index}-keep`, point: joint.keep, text: 'считаем' });
    }
  });
  return { shapes, labels };
};

export const boundsOf = (points: readonly NormalizedPoint[]): NormalizedBounds | null => {
  if (points.length === 0) return null;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
};

/**
 * Те же фигуры слоем без выбора: пока ставят точки, щелчок по готовой фигуре обязан ставить точку,
 * а слой обмера в этом случае выбрал бы её.
 */
export const backdropPainter = (
  shapes: readonly OverlayMeasurement[],
  colors: Readonly<Record<string, string>>,
): LayerPainter => {
  const state: MeasurementOverlayState = {
    measurements: shapes,
    selectedId: null,
    hoveredId: null,
    draft: [],
    draftType: null,
    draftHover: null,
    dragOverride: null,
  };
  const style = { colors, fallbackColor: colors.draft ?? 'CanvasText' };
  return {
    paint: (context, placement, ratio, area) => {
      drawMeasurements(context, placement, state, style, ratio, area);
    },
    touches: (placement, ratio, area) => measurementsTouch(placement, state, ratio, area),
  };
};

const TOKENS = {
  accepted: '--cad-zone-mop',
  unreviewed: '--cad-zone-wet',
  excluded: '--cad-zone-other',
  problem: '--cad-construction-check',
  draft: '--sheet-ink-danger',
  joint: '--cad-layer-5',
} as const;

/** Цвета из токенов листа: бумага светлая в обеих темах. */
export const readPlanColors = (): Readonly<Record<string, string>> => {
  const style = typeof window === 'undefined' ? null : getComputedStyle(document.documentElement);
  return Object.fromEntries(
    Object.entries(TOKENS).map(([key, token]) => [
      key,
      style?.getPropertyValue(token).trim() || 'CanvasText',
    ]),
  );
};
