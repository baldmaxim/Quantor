'use client';

import type { CadMonolithSheetMasksRead, CadMonolithSheetRead } from '@quantor/api-client';
import { useEffect, useMemo, useRef, useState, type FC } from 'react';

import { Button, Skeleton, StatusBadge } from '@/components/ui';
import {
  MONOLITH_LAYERS,
  OPENING_REVIEW_LAYER,
  type MonolithLayerKey,
} from '@/lib/cad/monolith-painter';
import {
  drawStairCaption,
  STAIR_HOLE_CAPTION,
  STAIR_ZONE_CAPTION,
  stairHoleIds,
} from '@/lib/cad/stair-captions';
import { mergedSheetState } from '@/lib/cad/sheet-state';
import { useCadMonolithSheetMasks, useUpdateCadMonolithSheet } from '@/lib/cad/monolith-queries';
import { errorMessage, extractCode, extractMessage } from '@/lib/errors';
import { countOf } from '@/lib/format';
import { useHasPermission } from '@/lib/session';
import { sheetStatusOf } from '@/lib/sheet-status';

type MaskLayerKey =
  'slab' | 'slab_hole' | 'shaft_review' | 'wall' | 'column' | 'stair_review' | 'other';

interface IMaskLayerStyle {
  readonly key: MaskLayerKey;
  readonly label: string;
  readonly fill: string;
  readonly stroke: string;
  readonly swatch: string;
}

/** Цвет слоя - тот же, что на плане листа. */
const sheetStyle = (key: MonolithLayerKey) => {
  const style = MONOLITH_LAYERS.find((layer) => layer.key === key) ?? OPENING_REVIEW_LAYER;
  return { fill: style.fill, stroke: style.stroke, swatch: style.swatch };
};

const MASK_LAYERS: readonly IMaskLayerStyle[] = [
  { ...sheetStyle('slab'), key: 'slab', label: 'Плиты / фундамент' },
  { ...sheetStyle('slab_hole'), key: 'slab_hole', label: 'Проёмы в плите' },
  OPENING_REVIEW_LAYER,
  { ...sheetStyle('wall'), key: 'wall', label: 'Стены / ядра' },
  { ...sheetStyle('column'), key: 'column', label: 'Колонны / пилоны' },
  ...MONOLITH_LAYERS.flatMap((layer) =>
    layer.key === 'stair_review' ? [{ ...layer, key: 'stair_review' as const }] : [],
  ),
  {
    key: 'other',
    label: 'Прочие элементы',
    fill: 'rgba(16, 185, 129, 0.40)',
    stroke: '#059669',
    swatch: '#059669',
  },
];

const CANVAS_WIDTH = 640;
const CANVAS_HEIGHT = 420;
const CANVAS_PADDING = 16;

export const classifyMaskLayer = (elementClass: string): MaskLayerKey => {
  const normalized = elementClass.trim().toLowerCase();
  if (normalized === 'shaft_review' || normalized === 'stair_review') return normalized;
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
 * Поворот координат точки страницы `(x, y)` в пунктах PDF с учётом `rotation` (`0/90/180/270`).
 */
export const rotateMaskPoint = (
  x: number,
  y: number,
  pageWidth: number,
  pageHeight: number,
  rotation: number,
): readonly [number, number] => {
  const normalized = ((rotation % 360) + 360) % 360;
  if (normalized === 90) return [pageHeight - y, x];
  if (normalized === 180) return [pageWidth - x, pageHeight - y];
  if (normalized === 270) return [y, pageWidth - x];
  return [x, y];
};

export const monolithKindLabel = (kind: string): string => {
  switch (kind) {
    case 'vertical':
      return 'Вертикал';
    case 'horizontal':
      return 'Перекрытия';
    case 'foundation':
      return 'Фундамент';
    case 'combined':
      return 'Смешанный';
    case 'unknown':
      return 'Не определён';
    default:
      return kind;
  }
};

export const monolithModeLabel = (mode: string): string => {
  if (mode === 'revit_raster_tiles') return 'растр-тайлы';
  if (mode === 'single_raster') return 'единый растр';
  if (mode === 'mixed') return 'растр и вектор';
  return 'вектор';
};

const coreWord = (count: number): string => {
  const tail = count % 100;
  const last = count % 10;
  if (tail >= 11 && tail <= 14) return 'ядер';
  if (last === 1) return 'ядро';
  if (last >= 2 && last <= 4) return 'ядра';
  return 'ядер';
};

const formatCompactArea = (area: number): string => {
  if (area >= 100) return Math.round(area).toString();
  if (area >= 10) return area.toFixed(1);
  return area.toFixed(2);
};

/**
 * Компактная сводка элементов монолита для одной строки листа:
 * например, `плита 1862 м² · 22 кол · 2 ядра`.
 */
export const monolithCompactSummary = (sheet: CadMonolithSheetRead): string => {
  const keys = Array.from(new Set([...Object.keys(sheet.areas_m2), ...Object.keys(sheet.counts)]));
  const parts: string[] = [];

  for (const key of keys) {
    const count = sheet.counts[key];
    const area = sheet.areas_m2[key];
    const hasCount = count !== undefined && count > 0;
    const hasArea = area !== undefined && area > 0;
    if (!hasCount && !hasArea) continue;

    switch (key) {
      case 'slab':
        if (hasArea) parts.push(`плита ${formatCompactArea(area)} м²`);
        else if (hasCount) parts.push(countOf(count, ['плита', 'плиты', 'плит']));
        break;
      case 'foundation':
        if (hasArea) parts.push(`фундамент ${formatCompactArea(area)} м²`);
        else if (hasCount) parts.push(`${count} фунд.`);
        break;
      case 'slab_hole':
        if (hasCount) parts.push(`${count} проём.`);
        else if (hasArea) parts.push(`проёмы ${formatCompactArea(area)} м²`);
        break;
      case 'column':
        if (hasCount) parts.push(`${count} кол`);
        else if (hasArea) parts.push(`колонны ${formatCompactArea(area)} м²`);
        break;
      case 'pillar':
        if (hasCount) parts.push(`${count} пил`);
        else if (hasArea) parts.push(`пилоны ${formatCompactArea(area)} м²`);
        break;
      case 'wall':
        if (hasCount) parts.push(`${count} стен`);
        else if (hasArea) parts.push(`стены ${formatCompactArea(area)} м²`);
        break;
      case 'core':
        if (hasCount) parts.push(`${count} ${coreWord(count)}`);
        else if (hasArea) parts.push(`ядра ${formatCompactArea(area)} м²`);
        break;
      default: {
        const label = ELEMENT_CLASS_LABELS[key] ?? key;
        if (hasCount && hasArea) {
          parts.push(`${label}: ${count} (${formatCompactArea(area)} м²)`);
        } else if (hasCount) {
          parts.push(`${label}: ${count}`);
        } else if (hasArea) {
          parts.push(`${label} ${formatCompactArea(area)} м²`);
        }
        break;
      }
    }
  }

  return parts.join(' · ');
};

const ELEMENT_CLASS_LABELS: Readonly<Record<string, string>> = {
  slab: 'Плиты',
  foundation: 'Фундамент',
  slab_hole: 'Проёмы',
  side_slab: 'Соседние части плит',
  shaft_review: 'Возможные проёмы',
  stair_review: 'Лестницы на проверку',
  column: 'Колонны',
  pillar: 'Пилоны',
  wall: 'Стены',
  core: 'Ядра',
  vertical: 'Вертикали',
  beam: 'Балки',
  capital: 'Капители',
  zone: 'Зоны толщины',
  unresolved_zone: 'Зоны без толщины',
  review: 'Спорные',
};

const drawMasksToCanvas = (
  canvas: HTMLCanvasElement,
  masks: CadMonolithSheetMasksRead,
  visibleLayers: Readonly<Record<MaskLayerKey, boolean>>,
): void => {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const pageWidth =
    masks.page_size_pt.length >= 2 && (masks.page_size_pt[0] ?? 0) > 0
      ? (masks.page_size_pt[0] ?? 842)
      : 842;
  const pageHeight =
    masks.page_size_pt.length >= 2 && (masks.page_size_pt[1] ?? 0) > 0
      ? (masks.page_size_pt[1] ?? 595)
      : 595;

  const normalizedRot = ((masks.rotation % 360) + 360) % 360;
  const rotWidth = normalizedRot === 90 || normalizedRot === 270 ? pageHeight : pageWidth;
  const rotHeight = normalizedRot === 90 || normalizedRot === 270 ? pageWidth : pageHeight;

  let minX = 0;
  let minY = 0;
  let maxX = rotWidth;
  let maxY = rotHeight;

  if (masks.window_pt && masks.window_pt.length === 4) {
    const [wx0, wy0, wx1, wy1] = masks.window_pt;
    if (
      wx0 !== undefined &&
      wy0 !== undefined &&
      wx1 !== undefined &&
      wy1 !== undefined &&
      wx1 > wx0 &&
      wy1 > wy0
    ) {
      const corners = [
        rotateMaskPoint(wx0, wy0, pageWidth, pageHeight, masks.rotation),
        rotateMaskPoint(wx1, wy0, pageWidth, pageHeight, masks.rotation),
        rotateMaskPoint(wx1, wy1, pageWidth, pageHeight, masks.rotation),
        rotateMaskPoint(wx0, wy1, pageWidth, pageHeight, masks.rotation),
      ];
      const xs = corners.map((pt) => pt[0]);
      const ys = corners.map((pt) => pt[1]);
      const cMinX = Math.min(...xs);
      const cMaxX = Math.max(...xs);
      const cMinY = Math.min(...ys);
      const cMaxY = Math.max(...ys);
      if (cMaxX > cMinX && cMaxY > cMinY) {
        minX = cMinX;
        minY = cMinY;
        maxX = cMaxX;
        maxY = cMaxY;
      }
    }
  }

  const boxW = Math.max(maxX - minX, 1);
  const boxH = Math.max(maxY - minY, 1);
  const availW = Math.max(canvas.width - CANVAS_PADDING * 2, 1);
  const availH = Math.max(canvas.height - CANVAS_PADDING * 2, 1);
  const scale = Math.min(availW / boxW, availH / boxH);
  const offsetX = CANVAS_PADDING + (availW - boxW * scale) / 2;
  const offsetY = CANVAS_PADDING + (availH - boxH * scale) / 2;

  const toCanvas = (x: number, y: number): readonly [number, number] => {
    const [rx, ry] = rotateMaskPoint(x, y, pageWidth, pageHeight, masks.rotation);
    return [offsetX + (rx - minX) * scale, offsetY + (ry - minY) * scale];
  };

  // Фон и рамка области листа.
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.fillRect(offsetX, offsetY, boxW * scale, boxH * scale);
  ctx.strokeRect(offsetX, offsetY, boxW * scale, boxH * scale);

  // Отрисовываем по порядку слоёв: плиты снизу, затем проёмы, стены и колонны поверх.
  for (const layer of MASK_LAYERS) {
    if (!visibleLayers[layer.key]) continue;
    ctx.fillStyle = layer.fill;
    ctx.strokeStyle = layer.stroke;
    ctx.lineWidth = 1.25;
    // Зона поиска, а не бетон: пунктир, как на листе.
    ctx.setLineDash(layer.key === 'stair_review' ? [6, 3] : []);

    for (const element of masks.elements) {
      if (classifyMaskLayer(element.element_class) !== layer.key) continue;
      for (const polygon of element.polygons_pt) {
        ctx.beginPath();
        let hasGeometry = false;
        for (const ring of polygon) {
          if (ring.length < 2) continue;
          const first = ring[0];
          if (!first || first.length < 2) continue;
          const [startX, startY] = toCanvas(first[0] ?? 0, first[1] ?? 0);
          ctx.moveTo(startX, startY);
          for (let idx = 1; idx < ring.length; idx += 1) {
            const pt = ring[idx];
            if (!pt || pt.length < 2) continue;
            const [cxPt, cyPt] = toCanvas(pt[0] ?? 0, pt[1] ?? 0);
            ctx.lineTo(cxPt, cyPt);
          }
          ctx.closePath();
          hasGeometry = true;
        }
        if (hasGeometry) {
          ctx.fill('evenodd');
          ctx.stroke();
        }
      }
    }
  }
  ctx.setLineDash([]);

  const holes = stairHoleIds(
    masks.elements,
    (el) => classifyMaskLayer(el.element_class) === 'slab_hole',
  );
  for (const element of masks.elements) {
    const key = classifyMaskLayer(element.element_class);
    const zone = key === 'stair_review';
    if (!visibleLayers[key] || (!zone && !holes.has(element.id))) continue;
    const points = element.polygons_pt.flatMap((polygon) =>
      (polygon[0] ?? []).map(([x = 0, y = 0]) => toCanvas(x, y)),
    );
    if (points.length === 0) continue;
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    ctx.textBaseline = zone ? 'bottom' : 'middle';
    drawStairCaption(
      ctx,
      zone ? STAIR_ZONE_CAPTION : STAIR_HOLE_CAPTION,
      (Math.min(...xs) + Math.max(...xs)) / 2,
      zone ? Math.min(...ys) - 3 : (Math.min(...ys) + Math.max(...ys)) / 2,
    );
  }
};

export interface ICadMonolithMaskPreviewProps {
  readonly projectId: string;
  readonly revisionId: string;
  readonly sheet: CadMonolithSheetRead;
  readonly onClose: () => void;
}

/** Предпросмотр контуров листа в списке документа. Принимают лист только в рабочей области. */
export const CadMonolithMaskPreview: FC<ICadMonolithMaskPreviewProps> = ({
  projectId,
  revisionId,
  sheet,
  onClose,
}) => {
  const masksQuery = useCadMonolithSheetMasks(projectId, revisionId, sheet.page_index, true);
  const canEdit = useHasPermission('document.upload');
  const updateMutation = useUpdateCadMonolithSheet(projectId, revisionId);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visibleLayers, setVisibleLayers] = useState<Readonly<Record<MaskLayerKey, boolean>>>({
    slab: true,
    slab_hole: true,
    shaft_review: true,
    wall: true,
    column: true,
    stair_review: true,
    other: true,
  });

  const layerCounts = useMemo(() => {
    const counts: Record<MaskLayerKey, number> = {
      slab: 0,
      slab_hole: 0,
      shaft_review: 0,
      wall: 0,
      column: 0,
      stair_review: 0,
      other: 0,
    };
    for (const el of masksQuery.data?.elements ?? []) {
      counts[classifyMaskLayer(el.element_class)] += 1;
    }
    return counts;
  }, [masksQuery.data]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !masksQuery.data) return;
    drawMasksToCanvas(canvas, masksQuery.data, visibleLayers);
  }, [masksQuery.data, visibleLayers]);

  const toggleLayer = (key: MaskLayerKey) => {
    setVisibleLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const status = sheetStatusOf(mergedSheetState(null, sheet, false));

  return (
    <div
      className="mt-[var(--s-4)] rounded-[var(--radius-sm)] border border-border bg-surface-muted/25 p-[var(--s-4)]"
      aria-label={`Предпросмотр контуров листа ${sheet.page_index}`}
    >
      <div className="mb-[var(--s-3)] flex flex-wrap items-center justify-between gap-[var(--s-3)]">
        <div className="flex flex-wrap items-center gap-[var(--s-2)]">
          <p className="m-0 text-xs font-semibold text-text">
            Контуры листа {sheet.page_index}
            {sheet.title ? ` — ${sheet.title}` : ''}
          </p>
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
          {masksQuery.data && masksQuery.data.rotation !== 0 && (
            <span className="text-micro text-muted">Поворот {masksQuery.data.rotation}°</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-[var(--s-2)]">
          {canEdit && sheet.mask_status === 'approved' && (
            <Button
              type="button"
              variant="default"
              compact
              disabled={updateMutation.isPending}
              onClick={() =>
                updateMutation.mutate({
                  pageIndex: sheet.page_index,
                  body: { mask_status: 'needs_review', expected_updated_at: sheet.updated_at },
                })
              }
            >
              Вернуть на проверку
            </Button>
          )}
          <Button type="button" variant="ghost" compact onClick={onClose}>
            Закрыть
          </Button>
        </div>
      </div>

      {sheet.qa_notes.length > 0 && (
        <p className="mb-[var(--s-3)] text-xs text-warning">
          Замечания QA: {sheet.qa_notes.join('; ')}
        </p>
      )}

      {updateMutation.isError && (
        <p role="alert" className="mb-[var(--s-3)] text-xs text-danger">
          Не удалось обновить статус листа:{' '}
          {errorMessage(extractCode(updateMutation.error), extractMessage(updateMutation.error))}
        </p>
      )}

      {masksQuery.isPending && <Skeleton className="h-[240px] w-full" />}

      {masksQuery.isError && (
        <p role="alert" className="text-xs text-danger">
          Не удалось загрузить контуры листа:{' '}
          {errorMessage(extractCode(masksQuery.error), extractMessage(masksQuery.error))}
        </p>
      )}

      {masksQuery.data && (
        <>
          <div className="mb-[var(--s-3)] flex flex-wrap items-center gap-[var(--s-3)]">
            {MASK_LAYERS.filter(({ key }) =>
              key === 'other' || key === 'shaft_review' || key === 'stair_review'
                ? layerCounts[key] > 0
                : true,
            ).map((layer) => (
              <label
                key={layer.key}
                className="inline-flex cursor-pointer items-center gap-[var(--s-2)] text-xs text-text select-none"
              >
                <input
                  type="checkbox"
                  checked={visibleLayers[layer.key]}
                  onChange={() => toggleLayer(layer.key)}
                  className="accent-accent"
                />
                <span
                  aria-hidden="true"
                  className="inline-block h-[10px] w-[10px] rounded-[2px]"
                  style={{ backgroundColor: layer.swatch }}
                />
                <span>
                  {layer.label} ({layerCounts[layer.key]})
                </span>
              </label>
            ))}
          </div>

          <canvas
            ref={canvasRef}
            width={CANVAS_WIDTH}
            height={CANVAS_HEIGHT}
            aria-label={`Холст контуров листа ${sheet.page_index}`}
            className="block h-auto w-full max-w-full rounded-[var(--radius-sm)] border border-border bg-white"
          />
        </>
      )}
    </div>
  );
};
