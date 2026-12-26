import type { CadMonolithSheetRead } from '@quantor/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { pipelineSheet } from '@/components/workspace/cad/pipeline-fixtures';

import { CadPipelineSheetRow } from './CadPipelineSheetRow';

const KR: CadMonolithSheetRead = {
  id: 'm1',
  revision_id: 'r1',
  page_index: 2,
  title: 'Плита перекрытия',
  sheet_kind: 'horizontal',
  extraction_mode: 'revit_raster_tiles',
  elevation_m: 3.3,
  building_keys: ['К1'],
  has_masks: true,
  mask_status: 'approved',
  qa_notes: [],
  counts: {},
  areas_m2: { slab: 420.5 },
  updated_at: '2026-12-07T10:00:00Z',
};

const openRow = (monolith: CadMonolithSheetRead | null) => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ul>
        <CadPipelineSheetRow
          projectId="p1"
          revisionId="r1"
          position={3}
          sheet={pipelineSheet({ state: 'idle', convert: null, views: [] })}
          monolith={monolith}
          selected={false}
          selectable
          onSelectedChange={vi.fn()}
        />
      </ul>
    </QueryClientProvider>,
  );
  const toggle = screen.getAllByRole('button').find((node) => node.hasAttribute('aria-controls'));
  if (!toggle) throw new Error('Нет кнопки раскрытия строки');
  fireEvent.click(toggle);
};

describe('CadPipelineSheetRow: раскрытая строка', () => {
  it('лист тома КР не предлагает построение АР', () => {
    openRow(KR);
    expect(screen.getByText(/Лист КР строится вместе со всем томом/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Шаги листа' })).not.toBeInTheDocument();
  });

  it('лист АР показывает шаги как прежде', () => {
    openRow(null);
    expect(screen.getByRole('list', { name: 'Шаги листа' })).toBeInTheDocument();
    expect(screen.queryByText(/Лист КР строится/)).not.toBeInTheDocument();
  });
});
