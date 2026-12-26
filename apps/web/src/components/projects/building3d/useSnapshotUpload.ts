'use client';

import { writeCadBuildingSnapshot } from '@quantor/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, type RefObject } from 'react';

import type { IBuildingViewer } from '@/lib/cad/building-viewer-scene';
import { buildingSnapshotKey } from '@/lib/overview/snapshot-queries';
import { useHasPermission } from '@/lib/session';

import { useBuildingChrome } from './shell/building-chrome';

/** Предел сервера. */
const MAX_BYTES = 1024 * 1024;
/** Сначала человек получает модель, потом портал - картинку. */
const DELAY_MS = 1_500;
const IDLE_WAIT_MS = 3_000;

/** Виды, которые в этой вкладке уже пробовали отправить: отказ не повторяется по кругу. */
const tried = new Set<string>();

const storageKey = (projectId: string) => `quantor.building-snapshot.${projectId}`;

/** Хранилище бывает закрыто настройками браузера: тогда снимок просто отправится ещё раз. */
const sentVersion = (projectId: string): string | null => {
  try {
    return window.localStorage.getItem(storageKey(projectId));
  } catch {
    return null;
  }
};

const whenIdle = (run: () => void): (() => void) => {
  let idle: number | null = null;
  const timer = window.setTimeout(() => {
    // Safari до 26 версии requestIdleCallback не знает.
    if (typeof window.requestIdleCallback !== 'function') run();
    else idle = window.requestIdleCallback(run, { timeout: IDLE_WAIT_MS });
  }, DELAY_MS);
  return () => {
    window.clearTimeout(timer);
    if (idle !== null) window.cancelIdleCallback(idle);
  };
};

/**
 * Отправляет снимок модели для главной (ADR-0077). `version` - ключ данных модели на экране; `null` -
 * модель загружена не полностью или показана не в исходном виде. Один вид отправляется один раз.
 */
export const useSnapshotUpload = (
  viewer: RefObject<IBuildingViewer | null>,
  version: string | null,
): void => {
  const { snapshotOf: projectId } = useBuildingChrome();
  const allowed = useHasPermission('document.upload');
  const client = useQueryClient();

  useEffect(() => {
    if (projectId === null || version === null || !allowed) return undefined;
    const attempt = `${projectId}:${version}`;
    if (tried.has(attempt) || sentVersion(projectId) === version) return undefined;
    const send = async (): Promise<void> => {
      try {
        const image = await viewer.current?.snapshot();
        if (!image || image.size > MAX_BYTES) return;
        await writeCadBuildingSnapshot({
          throwOnError: true,
          path: { project_id: projectId },
          body: image,
          headers: { 'Content-Type': image.type },
        });
        await client.invalidateQueries({ queryKey: buildingSnapshotKey(projectId) });
        window.localStorage.setItem(storageKey(projectId), version);
      } catch {
        // Снимок - украшение главной: человеку об отказе сообщать нечего.
      }
    };
    return whenIdle(() => {
      tried.add(attempt);
      void send();
    });
  }, [allowed, client, projectId, version, viewer]);
};
