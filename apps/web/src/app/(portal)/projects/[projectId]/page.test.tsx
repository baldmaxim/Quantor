import * as client from '@quantor/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { Suspense, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cadSummaryKey } from '@/lib/cad/queue-queries';
import * as queries from '@/lib/queries';

import ProjectPage from './page';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  meta: { isPending: false },
  sheets: 6,
}));

// `ViewTransition` есть только в React, который подставляет Next; в тестах - обычный.
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  ViewTransition: ({ children }: { readonly children: ReactNode }) => children,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  usePathname: () => '/projects/p1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@quantor/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof client>()),
  listProjectDocuments: vi.fn(),
  listProjectRevisions: vi.fn(),
  listCadProjectRemarks: vi.fn(),
  readCadSummary: vi.fn(),
  readCadPipeline: vi.fn(),
  listRevisionSheets: vi.fn(),
}));
vi.mock('@/lib/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof queries>()),
  useFeatures: vi.fn(),
  useMeta: () => mocks.meta,
  useProject: () => ({
    isPending: false,
    data: { name: 'ЖК Пример', last_job: null, sheet_count: mocks.sheets },
  }),
  useUpdateDocumentCalc: () => ({ isPending: false, isError: false, mutate: vi.fn() }),
}));
vi.mock('@/lib/session', () => ({ useHasPermission: () => true }));
vi.mock('@/components/projects/CadQueuePopover', () => ({ CadQueuePopover: () => null }));
vi.mock('@/components/projects/ProjectBaseStatus', () => ({ ProjectBaseStatus: () => null }));
vi.mock('@/components/projects/ProjectVolumes', () => ({
  ProjectVolumes: () => <section aria-label="Объёмы сейчас" />,
}));
vi.mock('@/components/projects/DocumentPipelinePanel', () => ({
  DocumentPipelinePanel: () => null,
}));
vi.mock('@/components/projects/UploadFilesDialog', () => ({ UploadFilesDialog: () => null }));
vi.mock('@/components/ui/ThemeToggle', () => ({ ThemeToggle: () => null }));

const ok = (data: unknown) => Promise.resolve({ data }) as never;

const summary = (patch: Record<string, unknown> = {}) => ({
  sheets_total: 6,
  sheets_done: 3,
  sheets_review: 2,
  sheets_failed: 1,
  sheets_running: 0,
  sheets_idle: 0,
  documents_total: 1,
  documents: [
    {
      document_id: 'd1',
      sheets_total: 6,
      sheets_done: 3,
      sheets_review: 2,
      sheets_failed: 1,
      sheets_running: 0,
      sheets_idle: 0,
    },
  ],
  ...patch,
});

const mount = async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={<p>ждём</p>}>
          <ProjectPage params={Promise.resolve({ projectId: 'p1' })} />
        </Suspense>
      </QueryClientProvider>,
    );
  });
  return queryClient;
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.meta = { isPending: false };
  mocks.sheets = 6;
  vi.mocked(queries.useFeatures).mockReturnValue({
    'cad.export': true,
    'project.consistency': true,
  });
  vi.mocked(client.listProjectDocuments).mockReturnValue(
    ok({
      items: [{ id: 'd1', display_name: 'АР1.pdf', document_kind: 'pdf', include_in_calc: true }],
      total: 1,
    }),
  );
  vi.mocked(client.listProjectRevisions).mockReturnValue(
    ok([
      {
        id: 'r1',
        document_id: 'd1',
        geometry_status: 'ready',
        processing_status: 'unprocessed',
        sheet_count: 6,
        source_size: 10,
        source_metadata: {},
        created_at: '2026-09-01T10:00:00Z',
      },
    ]),
  );
  vi.mocked(client.listCadProjectRemarks).mockReturnValue(
    ok({ items: [], counts: { open: 0, fixed: 0, closed: 0 } }),
  );
  vi.mocked(client.readCadSummary).mockReturnValue(ok(summary()));
  vi.mocked(client.readCadPipeline).mockReturnValue(
    ok({
      revision_id: 'r1',
      sheets: [
        {
          page_index: 1,
          page_label: null,
          state: 'review',
          convert: { job_id: 'j1' },
          views: [{ view: 1, has_dxf: true, approved: false, open_remarks: 0 }],
        },
      ],
    }),
  );
  vi.mocked(client.listRevisionSheets).mockReturnValue(
    ok({ items: [{ page_index: 0 }, { page_index: 1 }] }),
  );
});

describe('главная проекта', () => {
  it('сверху ход проверки, под ним объёмы, ниже документы', async () => {
    await mount();
    const progress = await screen.findByRole('region', { name: 'Проверка листов' });
    expect(within(progress).getByRole('heading')).toHaveTextContent('Посчитано 5 из 6 листов');
    expect(within(progress).getByRole('list')).toHaveTextContent(
      '3Приняты2Не проверены1С ошибкой0Не обработаны',
    );
    const volumes = screen.getByRole('region', { name: 'Объёмы сейчас' });
    const documents = screen.getByRole('heading', { name: /^Документы/ });
    expect(progress.compareDocumentPosition(volumes)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(volumes.compareDocumentPosition(documents)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('сводка ещё считается - место под ход проверки занято', async () => {
    vi.mocked(client.readCadSummary).mockReturnValue(new Promise(() => undefined) as never);
    await mount();
    expect(screen.getByRole('status', { name: /ход проверки листов/ })).toBeInTheDocument();
  });

  it('сводка не посчиталась - при повторе запроса заготовка не мигает', async () => {
    vi.mocked(client.readCadSummary).mockRejectedValueOnce(new Error('сеть'));
    const queryClient = await mount();
    vi.mocked(client.readCadSummary).mockReturnValue(new Promise(() => undefined) as never);
    await act(async () => {
      void queryClient.refetchQueries({ queryKey: cadSummaryKey('p1') });
    });
    expect(client.readCadSummary).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('status', { name: /ход проверки листов/ })).toBeNull();
  });

  it('возможности портала ещё не пришли - место занято; листов нет - пустого места нет', async () => {
    vi.mocked(queries.useFeatures).mockReturnValue({});
    mocks.meta = { isPending: true };
    await mount();
    expect(screen.getByRole('status', { name: /ход проверки листов/ })).toBeInTheDocument();
    cleanup();
    mocks.sheets = 0;
    await mount();
    expect(screen.queryByRole('status', { name: /ход проверки листов/ })).toBeNull();
  });

  it('«Проверить следующий лист» ведёт на неодобренный лист', async () => {
    await mount();
    const button = await screen.findByRole('button', { name: 'Проверить следующий лист' });
    await vi.waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    await vi.waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith('/projects/p1/workspace?revision=r1&page=2&tab=cad'),
    );
  });

  it('проверять нечего - кнопка выключена', async () => {
    vi.mocked(client.readCadSummary).mockReturnValue(
      ok(summary({ sheets_done: 5, sheets_review: 0, documents: [] })),
    );
    await mount();
    expect(await screen.findByRole('button', { name: 'Проверить следующий лист' })).toBeDisabled();
  });

  it('действия и разделы на месте: полоса вместо «Пути проекта», каркас - ссылкой', async () => {
    await mount();
    expect(screen.getByRole('navigation', { name: 'Разделы проекта' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Путь проекта' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Каркас здания' })).toHaveAttribute(
      'href',
      '/projects/p1/frame',
    );
    expect(screen.getAllByRole('button', { name: 'Загрузить файл' }).length).toBeGreaterThan(0);
    const open = await screen.findAllByRole('link', { name: 'Открыть рабочую область' });
    expect(open[0]).toHaveAttribute('href', '/projects/p1/workspace?revision=r1');
  });

  it('CAD выключен - нет ни хода проверки, ни объёмов', async () => {
    vi.mocked(queries.useFeatures).mockReturnValue({});
    await mount();
    expect(screen.queryByRole('region', { name: 'Проверка листов' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Объёмы сейчас' })).toBeNull();
    expect(client.readCadSummary).not.toHaveBeenCalled();
  });
});
