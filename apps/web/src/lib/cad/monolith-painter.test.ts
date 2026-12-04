import type { CadMonolithSheetMasksRead } from '@quantor/api-client';
import { describe, expect, it, vi } from 'vitest';

import type { SheetPlacement } from '@/lib/viewer/coordinates';

import {
  classifyMonolithLayer,
  createMonolithPainter,
  DEFAULT_MONOLITH_VISIBLE_LAYERS,
  normalizeMonolithPoint,
} from './monolith-painter';

interface IMockContext {
  readonly context: CanvasRenderingContext2D;
  readonly fillCalls: string[];
  readonly strokeCalls: number;
  readonly clearRect: ReturnType<typeof vi.fn>;
  readonly fill: ReturnType<typeof vi.fn>;
  readonly stroke: ReturnType<typeof vi.fn>;
  readonly moveTo: ReturnType<typeof vi.fn>;
  readonly lineTo: ReturnType<typeof vi.fn>;
  readonly closePath: ReturnType<typeof vi.fn>;
  readonly beginPath: ReturnType<typeof vi.fn>;
  readonly fillStyles: string[];
}

const mockContext = (): IMockContext => {
  const fillCalls: string[] = [];
  const fillStyles: string[] = [];
  let currentFillStyle = '';

  const clearRect = vi.fn();
  const beginPath = vi.fn();
  const moveTo = vi.fn();
  const lineTo = vi.fn();
  const closePath = vi.fn();
  const fill = vi.fn((rule?: CanvasFillRule) => {
    fillCalls.push(rule ?? 'nonzero');
    fillStyles.push(currentFillStyle);
  });
  const stroke = vi.fn();

  const ctx = {
    canvas: { width: 1000, height: 800 },
    setTransform: vi.fn(),
    clearRect,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath,
    rect: vi.fn(),
    clip: vi.fn(),
    scale: vi.fn(),
    moveTo,
    lineTo,
    closePath,
    fill,
    stroke,
    lineWidth: 1,
    lineJoin: 'miter',
    globalAlpha: 1,
    strokeStyle: '',
    get fillStyle() {
      return currentFillStyle;
    },
    set fillStyle(value: string) {
      currentFillStyle = value;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    context: ctx,
    fillCalls,
    get strokeCalls() {
      return stroke.mock.calls.length;
    },
    clearRect,
    fill,
    stroke,
    moveTo,
    lineTo,
    closePath,
    beginPath,
    fillStyles,
  };
};

const PLACEMENT: SheetPlacement = {
  x: 100,
  y: 50,
  width: 800,
  height: 400,
  rotation: 0,
};

const sampleMasks = (rotation = 0): CadMonolithSheetMasksRead => ({
  revision_id: 'rev-1',
  page_index: 87,
  sheet_kind: 'horizontal',
  mask_status: 'ready',
  page_size_pt: [1000, 500],
  rotation,
  window_pt: null,
  elements: [
    {
      id: 'el-slab',
      element_class: 'slab',
      area_m2: 120,
      polygons_pt: [
        [
          // Внешний контур плиты
          [
            [100, 50],
            [900, 50],
            [900, 450],
            [100, 450],
          ],
          // Внутренний проём в плите
          [
            [400, 150],
            [600, 150],
            [600, 350],
            [400, 350],
          ],
        ],
      ],
    },
    {
      id: 'el-hole',
      element_class: 'slab_hole',
      area_m2: 10,
      polygons_pt: [
        [
          [
            [400, 150],
            [600, 150],
            [600, 350],
            [400, 350],
          ],
        ],
      ],
    },
    {
      id: 'el-col',
      element_class: 'column',
      area_m2: 0.25,
      polygons_pt: [
        [
          [
            [200, 100],
            [250, 100],
            [250, 150],
            [200, 150],
          ],
        ],
      ],
    },
  ],
});

describe('normalizeMonolithPoint', () => {
  it('нормализует координаты при rotation=0', () => {
    const [u, v] = normalizeMonolithPoint(250, 100, 1000, 500, 0);
    expect(u).toBeCloseTo(0.25, 6);
    expect(v).toBeCloseTo(0.2, 6);
  });

  it('нормализует координаты при rotation=90 (контрольный пример p87)', () => {
    const [u, v] = normalizeMonolithPoint(180, 2414, 2591, 1417, 90);
    expect(u).toBeCloseTo((2591 - 2414) / 2591, 6);
    expect(v).toBeCloseTo(180 / 1417, 6);
    expect(u).toBeCloseTo(0.0683, 3);
    expect(v).toBeCloseTo(0.127, 3);
  });

  it('нормализует координаты при rotation=180', () => {
    const [u, v] = normalizeMonolithPoint(200, 100, 1000, 500, 180);
    expect(u).toBeCloseTo(0.8, 6);
    expect(v).toBeCloseTo(0.8, 6);
  });

  it('нормализует координаты при rotation=270 и -90', () => {
    const [u1, v1] = normalizeMonolithPoint(100, 300, 1000, 500, 270);
    expect(u1).toBeCloseTo(0.3, 6);
    expect(v1).toBeCloseTo(0.8, 6);

    const [u2, v2] = normalizeMonolithPoint(100, 300, 1000, 500, -90);
    expect(u2).toBeCloseTo(u1, 6);
    expect(v2).toBeCloseTo(v1, 6);
  });
});

describe('classifyMonolithLayer', () => {
  it('раскладывает классы элементов по слоям', () => {
    expect(classifyMonolithLayer('slab')).toBe('slab');
    expect(classifyMonolithLayer('foundation')).toBe('slab');
    expect(classifyMonolithLayer('slab_hole')).toBe('slab_hole');
    expect(classifyMonolithLayer('opening')).toBe('slab_hole');
    expect(classifyMonolithLayer('column')).toBe('column');
    expect(classifyMonolithLayer('pillar')).toBe('column');
    expect(classifyMonolithLayer('wall')).toBe('wall');
    expect(classifyMonolithLayer('core')).toBe('wall');
    expect(classifyMonolithLayer('beam')).toBe('other');
  });
});

describe('createMonolithPainter', () => {
  it('рисует полигон с отверстиями через fill("evenodd") в порядке slab -> slab_hole -> column', () => {
    const mock = mockContext();
    const painter = createMonolithPainter(
      { masks: sampleMasks(0), visibleLayers: DEFAULT_MONOLITH_VISIBLE_LAYERS },
      { clear: true },
    );

    painter.paint(mock.context, PLACEMENT, 1, null);

    expect(mock.clearRect).toHaveBeenCalledTimes(1);
    expect(mock.fillCalls).toEqual(['evenodd', 'evenodd', 'evenodd']);
    expect(mock.strokeCalls).toBe(3);
    // Плита (2 кольца) + проём (1 кольцо) + колонна (1 кольцо) = 4 замкнутых кольца
    expect(mock.closePath).toHaveBeenCalledTimes(4);
    // Порядок цветов заливки: плиты (синий) -> проёмы (оранжевый) -> колонны (красный)
    expect(mock.fillStyles[0]).toContain('37, 99, 235');
    expect(mock.fillStyles[1]).toContain('234, 88, 12');
    expect(mock.fillStyles[2]).toContain('220, 38, 38');
  });

  it('учитывает фильтр видимости слоёв', () => {
    const mock = mockContext();
    const painter = createMonolithPainter(
      {
        masks: sampleMasks(0),
        visibleLayers: {
          slab: false,
          slab_hole: false,
          wall: true,
          column: true,
          other: true,
        },
      },
      { clear: false },
    );

    painter.paint(mock.context, PLACEMENT, 1, null);

    expect(mock.clearRect).not.toHaveBeenCalled();
    expect(mock.fillCalls).toEqual(['evenodd']);
    expect(mock.strokeCalls).toBe(1);
    expect(mock.fillStyles[0]).toContain('220, 38, 38');
  });

  it('корректно отвечает на touches при пересечении и вне полосы', () => {
    const painter = createMonolithPainter(
      { masks: sampleMasks(0), visibleLayers: DEFAULT_MONOLITH_VISIBLE_LAYERS },
      { clear: true },
    );

    // Колонна находится в u=[0.2, 0.25], v=[0.2, 0.3] -> screen x=[260, 300], y=[130, 170]
    expect(painter.touches(PLACEMENT, 1, [{ x: 250, y: 120, width: 60, height: 60 }])).toBe(true);
    // Область далеко за пределами листа
    expect(painter.touches(PLACEMENT, 1, [{ x: 0, y: 0, width: 20, height: 20 }])).toBe(false);
  });
});
