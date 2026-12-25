import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { IWorkspaceCadMask3d } from '../types';
import { MaskSheet3d } from './MaskSheet3d';

const scene = vi.hoisted(() => ({
  create: vi.fn(),
  setPlan: vi.fn(),
  setElement: vi.fn(),
  setColors: vi.fn(),
  dispose: vi.fn(),
  fit: vi.fn(),
}));
vi.mock('@/lib/cad/building-viewer-scene', () => ({
  createBuildingViewer: (...args: unknown[]) => {
    scene.create(...args);
    return scene;
  },
}));
vi.mock('@/lib/cad/useBuildingMasks', () => ({ useBuildingMasks: () => ({ data: undefined }) }));
vi.mock('@/lib/theme', () => ({ useTheme: () => 'light' }));

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

const masks = {
  page_index: 1,
  page_size_pt: [100, 100],
  rotation: 0,
  elements: [
    {
      id: 'w',
      element_class: 'wall',
      details: { view: '1.1' },
      polygons_pt: [
        [
          [
            [10, 10],
            [20, 10],
            [20, 20],
            [10, 20],
            [10, 10],
          ],
        ],
      ],
    },
  ],
};
const layers = { wall: true };

/** Узкий экран: `matches` меняется, как при повороте планшета. */
const stubWidth = (initial: boolean) => {
  let narrow = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('max-width') && narrow;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: boolean) =>
    act(() => {
      narrow = next;
      for (const listener of listeners) listener();
    });
};

it('выбор из сцены уходит в свежее состояние, смена выбора модель не пересобирает', () => {
  stubWidth(false);
  const first = vi.fn();
  const second = vi.fn();
  const state = (patch: object) =>
    ({
      masks,
      layers,
      sheet: { page_index: 1 },
      focusId: '',
      onPickElement: first,
      ...patch,
    }) as unknown as IWorkspaceCadMask3d;
  const { rerender, unmount } = render(<MaskSheet3d projectId="p" state={state({})} />);
  rerender(<MaskSheet3d projectId="p" state={state({ focusId: 'w', onPickElement: second })} />);
  expect(scene.setPlan).toHaveBeenCalledTimes(1);
  expect(scene.setElement).toHaveBeenLastCalledWith('w');
  scene.create.mock.calls[0]![1].onSelectElement('w');
  expect(second).toHaveBeenCalledWith('w');
  expect(first).not.toHaveBeenCalled();
  unmount();
  expect(scene.dispose).toHaveBeenCalled();
});

it('узкий экран: управление и сноска за «Вид 3D», сцена при раскрытии и повороте та же', () => {
  const resize = stubWidth(true);
  const state = {
    masks: {
      ...masks,
      elements: [...masks.elements, { ...masks.elements[0], id: 'w2', details: { view: '1.2' } }],
    },
    layers,
    sheet: { page_index: 1 },
    focusId: '',
    onPickElement: vi.fn(),
  } as unknown as IWorkspaceCadMask3d;
  render(<MaskSheet3d projectId="p" state={state} />);
  const toggle = screen.getByRole('button', { name: /^Вид 3D/ });
  const model = screen.getByRole('img', { name: 'Модель листа' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('button', { name: 'Вписать' })).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Вид плана' })).toBeNull();
  expect(screen.getByText(/Схема одного вида/)).not.toBeVisible();

  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('combobox', { name: 'Вид плана' })).toBeVisible();
  expect(screen.getByText(/Схема одного вида/)).toBeVisible();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('button', { name: 'Вписать' }));
  expect(scene.fit).toHaveBeenCalledTimes(1);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');

  resize(false);
  expect(screen.queryByRole('button', { name: /^Вид 3D/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Вписать' })).toBeVisible();
  expect(screen.getByRole('img', { name: 'Модель листа' })).toBe(model);
  expect(scene.create).toHaveBeenCalledTimes(1);
  expect(scene.setPlan).toHaveBeenCalledTimes(1);
  expect(scene.dispose).not.toHaveBeenCalled();
});
