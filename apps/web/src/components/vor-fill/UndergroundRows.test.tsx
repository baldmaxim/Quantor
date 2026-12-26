import type {
  ProjectVolumeGroupRead,
  VorObjectRead,
  VorObjectSourceRead,
} from '@quantor/api-client';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/queries', () => ({ useSheets: () => ({ data: undefined }) }));

import { ProjectVolumesTable } from '@/components/projects/ProjectVolumesTable';
import { vorItem } from '@/lib/cad/vor-fixtures';
import { groupOnSheet, sheetHref, sheetKey } from '@/lib/vor-fill/sheet-links';

import { VorFillObjects } from './VorFillObjects';
import { VorFillTable } from './VorFillTable';

/** Подземная часть в «Объёмах» и ВОР: у её листов нет ни вида, ни задания CAD. */

const source = (patch: Partial<VorObjectSourceRead> = {}): VorObjectSourceRead => ({
  label: 'КР1 · лист 12',
  revision_id: 'r1',
  job_id: null,
  page_index: 11,
  view: null,
  note: null,
  ...patch,
});
const cadSource = source({ label: 'План · лист 12', job_id: 'j1', view: 0 });

const NOTE = 'По допущению: 63,75 м², участков: 1';
const wall: VorObjectRead = {
  group_key: 'underground|wall|0a1b2c3d4e',
  kind: 'underground',
  title: 'Стены в грунте: оклеечная гидроизоляция',
  quantities: [{ unit: 'm2', value: 63.75 }],
  incomplete: true,
  sources: [source()],
  note: NOTE,
};
const masonry: VorObjectRead = {
  group_key: 'masonry|200|',
  kind: 'construction',
  title: 'Кладка',
  quantities: [{ unit: 'm2', value: 5 }],
  incomplete: false,
  sources: [cadSource],
};
const HREF = '/projects/p1/underground?kind=wall&revision=r1&page=12';
const link = (name: string) => screen.getByRole('link', { name });

describe('ссылки подземной части', () => {
  it('лист без вида не совпадает с листом CAD той же страницы', () => {
    for (const view of [0, 1]) {
      expect(sheetKey(source())).not.toBe(sheetKey(source({ view })));
    }
    const keys = [masonry.group_key, wall.group_key];
    expect(groupOnSheet(keys, [masonry, wall], source())).toBe(wall.group_key);
    expect(groupOnSheet(keys, [masonry, wall], cadSource)).toBe(masonry.group_key);
  });

  it('группа не нашлась - всё равно своя страница; лист CAD - рабочая область', () => {
    expect(sheetHref('p1', source(), 5, null)).toBe('/projects/p1/underground?revision=r1&page=12');
    expect(sheetHref('p1', cadSource, 5, null)).toContain('/projects/p1/workspace?');
    expect(sheetHref('p1', cadSource, 5, masonry.group_key)).toContain('/projects/p1/workspace?');
  });
});

describe('строки подземной части', () => {
  it('«Объёмы»: название, примечание, источник', () => {
    const group: ProjectVolumeGroupRead = {
      kind: 'underground',
      title: 'Гидроизоляция подземной части',
      quantities: [],
      incomplete: true,
      incomplete_reason: 'часть не проверена',
      unavailable: null,
      objects: [wall],
    };
    render(<ProjectVolumesTable projectId="p1" groups={[group]} />);
    fireEvent.click(screen.getByRole('button', { name: /Гидроизоляция подземной части/ }));
    expect(screen.getByText(wall.title)).toBeInTheDocument();
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(link('КР1 · лист 12')).toHaveAttribute('href', HREF);
  });

  it('объекты ВОР: вид назван; строка без листов не падает', () => {
    const slopes = { ...wall, group_key: 'underground|slope|ff', title: 'Скосы', sources: [] };
    render(
      <VorFillObjects
        projectId="p1"
        objects={[wall, slopes]}
        canLink={false}
        emptyText=""
        onLink={vi.fn()}
      />,
    );
    expect(screen.getAllByText(/Подземная гидроизоляция/)).toHaveLength(2);
    expect(screen.getAllByText(NOTE)).toHaveLength(2);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(link('КР1 · лист 12')).toHaveAttribute('href', HREF);
  });

  it('позиция ВОР с двумя группами: каждый лист ведёт к своей', () => {
    render(
      <VorFillTable
        projectId="p1"
        objects={[masonry, wall]}
        items={[
          {
            item: vorItem({ id: 'a', name: 'Гидроизоляция', quantity: 60, unit: 'м2' }),
            status: 'differs',
            customer_quantity: 60,
            unit: 'm2',
            quantor_quantity: 68.75,
            incomplete: true,
            difference: 8.75,
            difference_percent: 14.6,
            group_keys: [masonry.group_key, wall.group_key],
            missing_group_keys: [],
            sources: [cadSource, source()],
            note: NOTE,
          },
        ]}
      />,
    );
    expect(link('КР1 · лист 12')).toHaveAttribute('href', HREF);
    expect(link('План · лист 12').getAttribute('href')).toContain('/projects/p1/workspace?');
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });
});
