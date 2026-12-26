import type { CadMaskSiteRead, CadSiteLevelRead } from '@quantor/api-client';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { SiteZone } from '@/lib/cad/mask-site';

import { MaskSite } from './MaskSite';

const viewer = vi.hoisted(() => ({
  setPlan: vi.fn(),
  setColors: vi.fn(),
  setStyle: vi.fn(),
  setExploded: vi.fn(),
  setMeasuring: vi.fn(),
  fit: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock('@/lib/cad/building-viewer-scene', () => ({ createBuildingViewer: () => viewer }));
vi.mock('@/lib/cad/model-ifc-queries', () => ({ useModelIfcEnabled: () => false }));

const level = (patch: Partial<CadSiteLevelRead>): CadSiteLevelRead => ({
  label: 'Плита',
  zone: 'tower',
  vertical_zone: null,
  grid: null,
  top_mm: 0,
  thickness_mm: 200,
  vertical_top_mm: null,
  slab_view: '5.1',
  vertical_view: null,
  note: '',
  ...patch,
});
const slab = {
  slabs_m: [
    [
      [
        [0, 0],
        [4, 0],
        [0, 4],
        [0, 0],
      ],
    ],
  ],
  verticals_m: [],
  residual_mm: 0,
};
const site = {
  accepted: false,
  job_id: 'job',
  revision_id: 'rev',
  masks_sha256: 'a'.repeat(64),
  reference: '5.1',
  levels: [
    level({ label: 'Стилобат', zone: 'podium', top_mm: 0 }),
    level({ label: 'Этаж 2', top_mm: 3000, slab_view: '6.1' }),
  ],
  views: { '5.1': slab, '6.1': slab },
} as unknown as CadMaskSiteRead;

const show = (zone: SiteZone = 'all') => {
  const actions = { onZone: vi.fn(), onOpen: vi.fn() };
  render(<MaskSite projectId="p1" site={site} zone={zone} {...actions} />);
  return actions;
};
const rail = () => within(screen.getByRole('complementary', { name: 'Этажи' }));

beforeEach(() => vi.clearAllMocks());

it('уровни разложены по частям здания, часть выбирается над списком', () => {
  const { onZone } = show();
  expect(rail().getAllByRole('list')).toHaveLength(2);
  expect(rail().getByText('+3,000')).toBeInTheDocument();
  fireEvent.change(rail().getByRole('combobox', { name: 'Часть здания' }), {
    target: { value: 'podium' },
  });
  expect(onZone).toHaveBeenCalledWith('podium');
});

it('выбор этажа открывает карточку, «Всё здание» возвращает общий вид', () => {
  const { onOpen } = show();
  fireEvent.click(rail().getByText('+3,000'));
  fireEvent.click(screen.getByRole('button', { name: 'Открыть план этажа' }));
  expect(onOpen).toHaveBeenCalledWith(6);
  expect(screen.getByRole('button', { name: 'Только этот этаж' })).toBeInTheDocument();
  const bar = within(screen.getByRole('toolbar', { name: 'Модель' }));
  fireEvent.click(bar.getByRole('button', { name: 'Всё здание' }));
  expect(screen.queryByRole('button', { name: 'Открыть план этажа' })).toBeNull();
  expect(viewer.fit).toHaveBeenCalled();
});
