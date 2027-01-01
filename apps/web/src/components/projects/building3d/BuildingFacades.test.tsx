import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { facadeView } from '@/components/workspace/cad/facades-v2-fixtures';
import { facadeCrop, facadeReferences } from '@/lib/cad/facade-plane';
import { BuildingFacades } from './BuildingFacades';

const data = vi.hoisted(() => ({ get: vi.fn(), url: vi.fn(), draw: vi.fn(), dispose: vi.fn() }));
vi.mock('@/lib/cad/facades-v2-queries', () => ({ useActiveFacadeViews: data.get }));
vi.mock('@/lib/queries', () => ({ useContentUrl: data.url }));
vi.mock('@/components/viewer/useDocumentBackend', () => ({
  useDocumentBackend: () => ({
    backend: {
      geometry: async () => ({ width: 2000, height: 1000, rotation: 0 }),
      render: data.draw,
    },
  }),
}));
vi.mock('@/lib/cad/facade-plane-scene', () => ({
  mountFacadePlane: () => ({ dispose: data.dispose }),
}));

const one = {
  ...facadeView({ status: 'candidate', body: 'raster', marks: [], elements_v2: [] }),
  revision_id: 'r1',
};
const two = { ...facadeView({ id: 'b', page_index: 0 }), revision_id: 'r2' };
it('листает растры без легенды, передаёт исходный индекс листа и освобождает сцену', async () => {
  data.get.mockReturnValue({ data: [one, { ...one, id: 'rejected', status: 'rejected' }, two] });
  data.url.mockReturnValue({ data: { url: 'test' } });
  const props = {
    projectId: 'p1',
    selectedId: null,
    onSelect: vi.fn(),
    openSheet: { open: vi.fn(), pending: null },
  };
  const result = render(<BuildingFacades {...props} />);
  expect(await screen.findByText('Вписать')).toBeVisible();
  expect(screen.getByText(/1 из 2/)).toBeVisible();
  expect(data.url).toHaveBeenCalledWith('r1');
  expect(data.draw).toHaveBeenCalledWith(
    expect.objectContaining({ pageIndex: 4, region: { x: 100, y: 50, width: 1800, height: 900 } }),
  );
  fireEvent.click(screen.getByText('Открыть лист 5'));
  expect(props.openSheet.open).toHaveBeenCalledWith(one);
  fireEvent.click(screen.getByRole('button', { name: 'Следующий фасад' }));
  expect(props.onSelect).toHaveBeenCalledWith('b');
  result.rerender(<BuildingFacades {...props} selectedId="b" />);
  await waitFor(() => expect(data.dispose).toHaveBeenCalled());
  expect(data.url).toHaveBeenCalledWith('r2');
  expect(screen.getByRole('button', { name: 'Следующий фасад' })).toBeDisabled();
});
it('сохраняет пропорцию и поворот PDF, не показывает весь документ при неверных границах', () => {
  const page = { width: 4000, height: 6000, rotation: 90 as const };
  const crop = facadeCrop({ bbox: [0, 0, 0.5, 0.25] }, page);
  expect(crop?.region).toEqual({ x: 3000, y: 0, width: 1000, height: 3000 });
  expect(crop?.aspect).toBeCloseTo(1 / 3);
  expect(facadeCrop({ bbox: [0, 0, 1.1, 1] }, page)).toBeNull();
  expect(facadeCrop({ bbox: [0, 0, 0, 1] }, page)).toBeNull();
});
it('отметки сами по себе не подтверждают размер и масштаб', () => {
  const marks = [0, 3000].map((value_mm, i) => ({
    text: '',
    value_mm,
    used: true,
    bbox: two.bbox,
    tip: [0.1, 0.8 - 0.4 * i] as [number, number],
  }));
  expect(facadeReferences({ ...one, marks }).supports).toBeNull();
  expect(facadeReferences({ ...two, marks, scale_status: 'weak' }).supports).toBeNull();
  expect(facadeReferences({ ...two, marks }).supports).toEqual({ low: 0, high: 3000, scale: 10 });
});
