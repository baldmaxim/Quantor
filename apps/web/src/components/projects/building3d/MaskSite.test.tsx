import type {
  CadDraftHeightsRead,
  CadDraftLevelHeightRead,
  CadMaskSiteRead,
  CadSiteLevelRead,
} from '@quantor/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { siteKey, type SiteZone } from '@/lib/cad/mask-site';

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
const upload = vi.hoisted(() => vi.fn());
vi.mock('./useSnapshotUpload', () => ({ useSnapshotUpload: upload }));
vi.mock('@/lib/session', () => ({ useHasPermission: () => true }));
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
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MaskSite projectId="p1" site={site} zone={zone} {...actions} />
    </QueryClientProvider>,
  );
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

it('Esc закрывает «Настроить модель», но не стирает введённые высоты', () => {
  const state: CadDraftLevelHeightRead = {
    can_undo: false,
    height_mm: null,
    manual: false,
    next_label: null,
    next_thickness_mm: null,
    next_top_mm: null,
    parts_mm: {},
    source: '',
    suggested_mm: null,
    thickness_mm: 200,
  };
  const heights: CadDraftHeightsRead = {
    inputs_sha256: 'b'.repeat(64),
    version: 1,
    levels: Object.fromEntries(site.levels.map((row) => [siteKey(row), state])),
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MaskSite
        projectId="p1"
        site={site}
        draft={{ key: 'd1', title: 'Том 1', isolated: false, site }}
        heights={heights}
        zone="all"
        onZone={vi.fn()}
        onOpen={vi.fn()}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(rail().getByText('+3,000'));
  const openSetup = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Ещё по зданию' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Настроить модель' }));
    return screen.getByRole('textbox', { name: 'Источник правки' });
  };
  const field = openSetup();
  fireEvent.change(field, { target: { value: 'разрез А-А' } });
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(screen.getByRole('textbox', { name: 'Источник правки' })).toHaveValue('разрез А-А');
  expect(screen.getByRole('button', { name: 'Открыть план этажа' })).toBeInTheDocument();

  fireEvent.change(field, { target: { value: '' } });
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(screen.queryByRole('textbox', { name: 'Источник правки' })).toBeNull();

  // Крестик закрывает и с вводом: заново открытая форма пуста, и Esc снова работает.
  fireEvent.change(openSetup(), { target: { value: 'разрез' } });
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть панель' }));
  const again = openSetup();
  expect(again).toHaveValue('');
  fireEvent.keyDown(again, { key: 'Escape' });
  expect(screen.queryByRole('textbox', { name: 'Источник правки' })).toBeNull();
});

it('снимок для главной - со сборки, но не с отдельного черновика и не с выбранного этажа', () => {
  show();
  expect(upload.mock.lastCall?.[1]).toEqual({ version: expect.stringMatching(/^site:job:/) });
  fireEvent.click(rail().getByText('+3,000'));
  expect(upload.mock.lastCall?.[1]).toBeNull();
  cleanup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MaskSite
        projectId="p1"
        site={site}
        draft={{ key: 'd1', title: 'Том 1', isolated: true, site }}
        zone="all"
        onZone={vi.fn()}
        onOpen={vi.fn()}
      />
    </QueryClientProvider>,
  );
  expect(upload.mock.lastCall?.[1]).toBeNull();
});
