/**
 * Рисовальщик полистовых масок монолита КР (`cad_monolith_sheets`) для просмотрщика
 * (Canvas2D, ADR-0015).
 *
 * Маски накладываются поверх открытого листа PDF в нормализованных координатах `0..1`
 * визуально повёрнутой страницы. Поддерживает протокол полос панорамирования (ADR-0025):
 * отсечение по охвату полигона и `touches` не строже `paint`.
 *
 * Многоугольники с внутренними кольцами (`polygon[0]` — внешний контур, `polygon[1:]` — отверстия)
 * заливаются с правилом `evenodd`, чтобы проёмы вырезались из заливки плиты, а сами проёмы
 * (`slab_hole`) рисуются поверх оранжевым контуром и заливкой.
 */

import type { CadMonolithSheetMasksRead } from '@quantor/api-client';

import type { SheetPlacement } from '@/lib/viewer/coordinates';
import { beginLayerPaint, boundsIntersectAny, visibleRects } from '@/lib/viewer/layer-paint';
import type { PixelRect } from '@/lib/viewer/layer-paint';
import type { LayerPainter } from '@/lib/viewer/viewport-layer';

import { beginOverPaint } from './remarks-painter';

export type MonolithLayerKey = 'slab' | 'slab_hole' | 'wall' | 'column' | 'other';

export interface IMonolithLayerStyle {
  readonly key: MonolithLayerKey;
  readonly label: string;
  readonly fill: string;
  readonly stroke: string;
  readonly swatch: string;
}

/**
 * Порядок отрисовки слоёв: плиты снизу, затем проёмы, стены и колонны поверх.
 */
export const MONOLITH_LAYERS: readonly IMonolithLayerStyle[] = [
  {
    key: 'slab',
    label: 'Плиты',
    fill: 'rgba(37, 99, 235, 0.30)',
    stroke: '#2563eb',
    swatch: '#2563eb',
  },
  {
    key: 'slab_hole',
    label: 'Проёмы',
    fill: 'rgba(234, 88, 12, 0.45)',
    stroke: '#ea580c',
    swatch: '#ea580c',
  },
  {
    key: 'wall',
    label: 'Стены',
    fill: 'rgba(124, 58, 237, 0.42)',
    stroke: '#7c3aed',
    swatch: '#7c3aed',
  },
  {
    key: 'column',
    label: 'Колонны',
    fill: 'rgba(220, 38, 38, 0.55)',
    stroke: '#dc2626',
    swatch: '#dc2626',
  },
  {
    key: 'other',
    label: 'Прочие',
    fill: 'rgba(16, 185, 129, 0.40)',
    stroke: '#059669',
    swatch: '#059669',
  },
];

export const DEFAULT_MONOLITH_VISIBLE_LAYERS: Readonly<Record<MonolithLayerKey, boolean>> = {
  slab: true,
  slab_hole: true,
  wall: true,
  column: true,
  other: true,
};

export interface IMonolithPaintData {
  readonly masks: CadMonolithSheetMasksRead;
  readonly visibleLayers: Readonly<Record<MonolithLayerKey, boolean>>;
}

const LINE_WIDTH = 1.5;
/** Запас отсечения на толщину штриха. */
const MARGIN = 4;

export const classifyMonolithLayer = (elementClass: string): MonolithLayerKey => {
  const normalized = elementClass.trim().toLowerCase();
  if (normalized === 'slab_hole' || normalized.includes('hole') || normalized.includes('opening')) {
    return 'slab_hole';
  }
  if (normalized === 'slab' || normalized === 'foundation' || normalized.includes('slab')) {
    return 'slab';
  }
  if (normalized === 'column' || normalized === 'pillar' || normalized.includes('column')) {
    return 'column';
  }
  if (normalized === 'wall' || normalized === 'core' || normalized.includes('wall')) {
    return 'wall';
  }
  return 'other';
};

/**
 * Переводит точку `(x, y)` из MediaBox (`polygons_pt`) в нормализованные координаты `(u, v)`
 * в `[0, 1] x [0, 1]` визуально повёрнутой страницы PDF размером `page_size_pt = [W, H]`.
 */
export const normalizeMonolithPoint = (
  x: number,
  y: number,
  pageWidth: number,
  pageHeight: number,
  rotation: number,
): readonly [number, number] => {
  const normalizedRot = ((rotation % 360) + 360) % 360;
  if (normalizedRot === 90) {
    return [(pageWidth - y) / pageWidth, x / pageHeight];
  }
  if (normalizedRot === 180) {
    return [(pageWidth - x) / pageWidth, (pageHeight - y) / pageHeight];
  }
  if (normalizedRot === 270) {
    return [y / pageWidth, (pageHeight - x) / pageHeight];
  }
  return [x / pageWidth, y / pageHeight];
};

interface INormalizedPolygon {
  /** Кольца многоугольника в нормализованных координатах: `[u0, v0, u1, v1, ...]`. */
  readonly rings: readonly (readonly number[])[];
  /** Охват `[minU, minV, maxU, maxV]`. */
  readonly bounds: readonly [number, number, number, number];
}

interface IPreparedLayer {
  readonly style: IMonolithLayerStyle;
  readonly polygons: readonly INormalizedPolygon[];
}

const prepareLayers = (data: IMonolithPaintData): readonly IPreparedLayer[] => {
  const { masks, visibleLayers } = data;
  const pageWidth = masks.page_size_pt[0] ?? 0;
  const pageHeight = masks.page_size_pt[1] ?? 0;
  if (pageWidth <= 0 || pageHeight <= 0) return [];

  const buckets: Record<MonolithLayerKey, INormalizedPolygon[]> = {
    slab: [],
    slab_hole: [],
    wall: [],
    column: [],
    other: [],
  };

  for (const element of masks.elements) {
    const layerKey = classifyMonolithLayer(element.element_class);
    if (!visibleLayers[layerKey]) continue;

    for (const polygon of element.polygons_pt) {
      const rings: number[][] = [];
      let minU = Infinity;
      let minV = Infinity;
      let maxU = -Infinity;
      let maxV = -Infinity;

      for (const ring of polygon) {
        if (ring.length < 2) continue;
        const coords: number[] = [];
        for (const pt of ring) {
          if (pt.length < 2) continue;
          const [u, v] = normalizeMonolithPoint(
            pt[0] ?? 0,
            pt[1] ?? 0,
            pageWidth,
            pageHeight,
            masks.rotation,
          );
          coords.push(u, v);
          if (u < minU) minU = u;
          if (v < minV) minV = v;
          if (u > maxU) maxU = u;
          if (v > maxV) maxV = v;
        }
        if (coords.length >= 4) {
          rings.push(coords);
        }
      }

      if (rings.length > 0 && Number.isFinite(minU)) {
        buckets[layerKey].push({
          rings,
          bounds: [minU, minV, maxU, maxV],
        });
      }
    }
  }

  const prepared: IPreparedLayer[] = [];
  for (const style of MONOLITH_LAYERS) {
    const polygons = buckets[style.key];
    if (polygons.length > 0) {
      prepared.push({ style, polygons });
    }
  }
  return prepared;
};

type ScreenRects = readonly { x: number; y: number; width: number; height: number }[];

const polygonHits = (
  bounds: readonly [number, number, number, number],
  placement: SheetPlacement,
  rects: ScreenRects,
): boolean =>
  boundsIntersectAny(
    placement.x + bounds[0] * placement.width,
    placement.y + bounds[1] * placement.height,
    placement.x + bounds[2] * placement.width,
    placement.y + bounds[3] * placement.height,
    rects,
  );

/**
 * Создаёт Canvas2D-рисовальщик масок монолита КР.
 * `clear: true` — слой рисует первым (сам очищает холст); `false` — поверх предыдущих слоёв.
 */
export const createMonolithPainter = (
  data: IMonolithPaintData,
  options: { readonly clear: boolean },
): LayerPainter => {
  const layers = prepareLayers(data);

  return {
    paint: (context, placement, ratio, area) => {
      const rects = options.clear
        ? beginLayerPaint(context, ratio, area, MARGIN)
        : beginOverPaint(context, ratio, area);

      if (layers.length > 0 && placement.width > 0 && placement.height > 0) {
        context.lineWidth = LINE_WIDTH;
        context.lineJoin = 'round';
        context.globalAlpha = 1;

        for (const layer of layers) {
          context.fillStyle = layer.style.fill;
          context.strokeStyle = layer.style.stroke;

          for (const polygon of layer.polygons) {
            if (!polygonHits(polygon.bounds, placement, rects)) continue;
            context.beginPath();
            for (const ring of polygon.rings) {
              const x0 = placement.x + (ring[0] ?? 0) * placement.width;
              const y0 = placement.y + (ring[1] ?? 0) * placement.height;
              context.moveTo(x0, y0);
              for (let idx = 2; idx + 1 < ring.length; idx += 2) {
                context.lineTo(
                  placement.x + (ring[idx] ?? 0) * placement.width,
                  placement.y + (ring[idx + 1] ?? 0) * placement.height,
                );
              }
              context.closePath();
            }
            context.fill('evenodd');
            context.stroke();
          }
        }
      }

      context.restore();
    },

    touches: (placement, ratio, area: readonly PixelRect[]) => {
      if (layers.length === 0 || placement.width <= 0 || placement.height <= 0) return false;
      const rects = visibleRects(area, ratio, MARGIN);
      return layers.some((layer) =>
        layer.polygons.some((polygon) => polygonHits(polygon.bounds, placement, rects)),
      );
    },
  };
};
