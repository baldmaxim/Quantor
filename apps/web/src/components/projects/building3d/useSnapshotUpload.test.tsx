import * as client from '@quantor/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IBuildingViewer } from '@/lib/cad/building-viewer-scene';

import { BuildingChromeContext, type IBuildingChrome } from './shell/building-chrome';
import { useSnapshotUpload } from './useSnapshotUpload';

const mocks = vi.hoisted(() => ({ canUpload: true }));

vi.mock('@quantor/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof client>()),
  writeCadBuildingSnapshot: vi.fn(),
}));
vi.mock('@/lib/session', () => ({ useHasPermission: () => mocks.canUpload }));

const image = new Blob(['x'], { type: 'image/webp' });
const snapshot = vi.fn(async () => image);
const viewer = { current: { snapshot } as unknown as IBuildingViewer };

const run = (snapshotOf: string | null, version: string | null) => {
  const chrome = { snapshotOf } as IBuildingChrome;
  return renderHook(() => useSnapshotUpload(viewer, version), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={new QueryClient()}>
        <BuildingChromeContext value={chrome}>{children}</BuildingChromeContext>
      </QueryClientProvider>
    ),
  });
};

const settle = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  window.localStorage.clear();
  mocks.canUpload = true;
  vi.mocked(client.writeCadBuildingSnapshot).mockResolvedValue({} as never);
});
afterEach(() => vi.useRealTimers());

describe('отправка снимка модели', () => {
  it('один вид отправляется один раз, новый - снова', async () => {
    run('p1', 'ar:1');
    await settle();
    expect(client.writeCadBuildingSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { project_id: 'p1' },
        body: image,
        headers: { 'Content-Type': 'image/webp' },
      }),
    );
    run('p1', 'ar:1');
    await settle();
    expect(client.writeCadBuildingSnapshot).toHaveBeenCalledTimes(1);
    run('p1', 'ar:2');
    await settle();
    expect(client.writeCadBuildingSnapshot).toHaveBeenCalledTimes(2);
  });

  it('не в исходном виде, не целиком или без права - не снимается', async () => {
    run(null, 'ar:3');
    run('p2', null);
    mocks.canUpload = false;
    run('p2', 'ar:3');
    await settle();
    expect(snapshot).not.toHaveBeenCalled();
    expect(client.writeCadBuildingSnapshot).not.toHaveBeenCalled();
  });

  it('отказ сервера не повторяется по кругу и не запоминается как отправленный', async () => {
    vi.mocked(client.writeCadBuildingSnapshot).mockRejectedValue(new Error('413'));
    run('p3', 'ar:1');
    await settle();
    run('p3', 'ar:1');
    await settle();
    expect(client.writeCadBuildingSnapshot).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('quantor.building-snapshot.p3')).toBeNull();
  });
});
