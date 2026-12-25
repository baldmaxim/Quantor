import type { CadProjectSummaryRead } from '@quantor/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NextReview from '@/lib/cad/next-review';

import { ProjectProgress } from './ProjectProgress';

const mocks = vi.hoisted(() => ({ push: vi.fn(), find: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/lib/cad/next-review', async (importOriginal) => ({
  ...(await importOriginal<typeof NextReview>()),
  findNextReviewHref: mocks.find,
}));

const SUMMARY = {
  sheets_total: 3,
  sheets_done: 1,
  sheets_review: 2,
  sheets_failed: 0,
  sheets_running: 0,
  sheets_idle: 0,
  documents: [{ document_id: 'd1', sheets_review: 2 }],
} as unknown as CadProjectSummaryRead;

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectProgress
        projectId="p1"
        summary={SUMMARY}
        documentIds={['d1']}
        openRevisionOf={() => 'r1'}
      />
    </QueryClientProvider>,
  );

/** Поиск листа, который тест заканчивает сам. */
const deferredSearch = () => {
  let resolve: (href: string) => void = () => undefined;
  mocks.find.mockReturnValue(
    new Promise<string>((done) => {
      resolve = done;
    }),
  );
  return (href: string) => act(async () => resolve(href));
};

const next = () => screen.getByRole('button', { name: 'Проверить следующий лист' });

describe('ProjectProgress: переход к следующему листу', () => {
  beforeEach(() => {
    mocks.push.mockReset();
    mocks.find.mockReset();
  });

  it('открывает найденный лист', async () => {
    const found = deferredSearch();
    mount();
    fireEvent.click(next());
    expect(mocks.find).toHaveBeenCalledWith(expect.any(QueryClient), 'p1', ['r1']);
    await found('/projects/p1/workspace?revision=r1');
    expect(mocks.push).toHaveBeenCalledWith('/projects/p1/workspace?revision=r1');
  });

  it('пока лист искали, компонент сняли - на лист не уводим', async () => {
    const found = deferredSearch();
    const { unmount } = mount();
    fireEvent.click(next());
    expect(mocks.find).toHaveBeenCalledTimes(1);
    unmount();
    await found('/projects/p1/workspace?revision=r1');
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
