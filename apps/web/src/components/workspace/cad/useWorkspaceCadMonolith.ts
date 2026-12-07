'use client';

import type { CadMonolithSheetRead } from '@quantor/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';

import { cadErrorText } from '@/lib/cad/errors';
import {
  classifyMonolithLayer,
  DEFAULT_MONOLITH_VISIBLE_LAYERS,
  type IMonolithPaintData,
  type MonolithLayerKey,
} from '@/lib/cad/monolith-painter';
import {
  cadMonolithSheetMasksKey,
  isMonolithJobActive,
  useCadMonolithSheetMasks,
  useCadMonolithSheets,
  useCreateCadMonolithJob,
  useUpdateCadMonolithSheet,
} from '@/lib/cad/monolith-queries';

import type { IWorkspaceCadMonolith } from './types';

interface IUseWorkspaceCadMonolithInput {
  readonly projectId: string;
  readonly revisionId: string | null;
  /** 0-based индекс страницы открытого листа в просмотрщике; `null` — лист не выбран. */
  readonly pageIndex: number | null;
  /** Флаг `cad.export` включён и ревизия открыта. */
  readonly load: boolean;
}

export interface IWorkspaceCadMonolithState {
  /** Данные для Canvas2D-рисовальщика поверх PDF; `null` — масок нет или показ выключен. */
  readonly paintData: IMonolithPaintData | null;
  /** Данные компактного блока управления в боковой панели CAD; `null` — у листа нет записи монолита. */
  readonly side: IWorkspaceCadMonolith | null;
  /** Карта листов монолита ревизии по 0-based индексу страницы (`item.page_index - 1 -> item`). */
  readonly sheetsByPageIndex: ReadonlyMap<number, CadMonolithSheetRead>;
}

/**
 * Полистовые маски монолита КР (`cad_monolith_sheets`) для текущего листа в рабочей области.
 *
 * Сопоставление страниц: в просмотрщике `sheet.page_index` 0-based, в `cad_monolith`
 * `page_index` 1-based (`sheet.page_index + 1`). Если по ревизии или текущему листу нет данных
 * монолита, возвращает `{ paintData: null, side: null }`.
 */
export const useWorkspaceCadMonolith = ({
  projectId,
  revisionId,
  pageIndex,
  load,
}: IUseWorkspaceCadMonolithInput): IWorkspaceCadMonolithState => {
  const [visible, setVisible] = useState(true);
  const [layers, setLayers] = useState<Readonly<Record<MonolithLayerKey, boolean>>>(
    DEFAULT_MONOLITH_VISIBLE_LAYERS,
  );

  const queryClient = useQueryClient();
  const sheetsQuery = useCadMonolithSheets(projectId, revisionId, load);
  const monolithPageIndex = pageIndex !== null ? pageIndex + 1 : null;
  const latestJob = sheetsQuery.data?.latest_job ?? null;
  const jobActive = isMonolithJobActive(latestJob?.status);

  const sheetsByPageIndex = useMemo<ReadonlyMap<number, CadMonolithSheetRead>>(() => {
    const map = new Map<number, CadMonolithSheetRead>();
    for (const item of sheetsQuery.data?.sheets ?? []) {
      map.set(item.page_index - 1, item);
    }
    return map;
  }, [sheetsQuery.data]);

  const currentSheet = useMemo(
    () => (pageIndex !== null ? (sheetsByPageIndex.get(pageIndex) ?? null) : null),
    [sheetsByPageIndex, pageIndex],
  );

  const shouldLoadMasks =
    load && revisionId !== null && currentSheet !== null && currentSheet.has_masks;

  const masksQuery = useCadMonolithSheetMasks(
    projectId,
    revisionId ?? '',
    shouldLoadMasks ? monolithPageIndex : null,
    shouldLoadMasks,
  );

  const updateMutation = useUpdateCadMonolithSheet(projectId, revisionId ?? '');
  const createJobMutation = useCreateCadMonolithJob(projectId, revisionId ?? '');

  const prevJobActiveRef = useRef(jobActive);
  const prevSheetVersionRef = useRef<{ readonly key: string; readonly updatedAt: string } | null>(
    null,
  );

  useEffect(() => {
    const wasActive = prevJobActiveRef.current;
    prevJobActiveRef.current = jobActive;

    if (revisionId === null || currentSheet === null) {
      prevSheetVersionRef.current = null;
      return;
    }

    const sheetKey = `${revisionId}:${currentSheet.page_index}`;
    const prevVersion = prevSheetVersionRef.current;
    prevSheetVersionRef.current = { key: sheetKey, updatedAt: currentSheet.updated_at };

    const jobFinished = wasActive && !jobActive;
    const sheetUpdated =
      prevVersion !== null &&
      prevVersion.key === sheetKey &&
      prevVersion.updatedAt !== currentSheet.updated_at;

    if (jobFinished || sheetUpdated) {
      void queryClient.invalidateQueries({
        queryKey: cadMonolithSheetMasksKey(projectId, revisionId, currentSheet.page_index),
      });
    }
  }, [jobActive, projectId, revisionId, currentSheet, queryClient]);

  const layerCounts = useMemo<Readonly<Record<MonolithLayerKey, number>>>(() => {
    const counts: Record<MonolithLayerKey, number> = {
      slab: 0,
      slab_hole: 0,
      wall: 0,
      column: 0,
      other: 0,
    };
    for (const el of masksQuery.data?.elements ?? []) {
      counts[classifyMonolithLayer(el.element_class)] += 1;
    }
    return counts;
  }, [masksQuery.data]);

  const paintData = useMemo<IMonolithPaintData | null>(() => {
    if (!visible || currentSheet === null || !masksQuery.data) return null;
    if (masksQuery.data.elements.length === 0) return null;
    return {
      masks: masksQuery.data,
      visibleLayers: layers,
    };
  }, [visible, currentSheet, masksQuery.data, layers]);

  if (currentSheet === null) {
    return { paintData: null, side: null, sheetsByPageIndex };
  }

  const side: IWorkspaceCadMonolith = {
    sheet: currentSheet,
    visible,
    onVisibleChange: setVisible,
    layers,
    onToggleLayer: (key) => {
      setLayers((prev) => ({ ...prev, [key]: !prev[key] }));
    },
    layerCounts,
    masks: masksQuery.data ?? null,
    masksLoading: currentSheet.has_masks && masksQuery.isPending,
    masksError: masksQuery.isError ? cadErrorText(masksQuery.error) : null,
    updating: updateMutation.isPending,
    updateError: updateMutation.isError ? cadErrorText(updateMutation.error) : null,
    onSetStatus: (status) => {
      updateMutation.mutate({
        pageIndex: currentSheet.page_index,
        body: { mask_status: status },
      });
    },
    jobActive,
    latestJob,
    launching: createJobMutation.isPending,
    launchError: createJobMutation.isError ? cadErrorText(createJobMutation.error) : null,
    onRefineWithAi: () => {
      createJobMutation.mutate({
        page_indexes: [currentSheet.page_index],
        force: true,
        run_ai_review: true,
        max_iterations: 3,
      });
    },
    onRecomputeSheet: () => {
      createJobMutation.mutate({
        page_indexes: [currentSheet.page_index],
        force: true,
        run_ai_review: false,
      });
    },
  };

  return { paintData, side, sheetsByPageIndex };
};
