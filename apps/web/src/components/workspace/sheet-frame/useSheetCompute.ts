'use client';

import { useEffect, useRef, useState } from 'react';

import type { IWorkspaceCadConvert } from '@/components/workspace/cad/types';
import { cadErrorText } from '@/lib/cad/errors';
import { useCreateCadJob } from '@/lib/cad/queries';

export interface ISheetCompute {
  readonly pending: boolean;
  /** Почему расчёт не начался; относится к листу, на котором его запускали. */
  readonly problem: string | null;
  readonly launch: () => void;
}

/**
 * «Посчитать лист» - тот же запуск, что в «Обработке листа»: одна страница, масштаб берёт сервер.
 * `null` - запускать нечего.
 */
export const useSheetCompute = (convert: IWorkspaceCadConvert | null): ISheetCompute => {
  const create = useCreateCadJob(convert?.projectId ?? '', convert?.revisionId ?? '');
  const [problem, setProblem] = useState<{ sheet: string; text: string } | null>(null);
  // Синхронная защита от двойного нажатия: isPending обновляется после рендера.
  const launching = useRef(false);
  const sheet = convert?.sheetId ?? null;
  const shown = useRef(sheet);
  useEffect(() => {
    shown.current = sheet;
  }, [sheet]);

  const launch = () => {
    if (!convert || launching.current || create.isPending) return;
    launching.current = true;
    setProblem(null);
    const fail = (text: string) => setProblem({ sheet: convert.sheetId, text });
    create.mutate(
      { pages: [convert.pageIndex], autoScale: true },
      {
        onSuccess: (job) => {
          // Неповторяемый отказ сервер возвращает как есть: показываем причину, а не открываем задание.
          if (job.status === 'failed' && !job.retryable) {
            fail(
              job.retry_blocked_reason ?? 'Расчёт листа завершился ошибкой, повторить его нельзя.',
            );
            return;
          }
          // Пока шёл запрос, человек мог уйти на другой лист: обратно его не возвращаем.
          if (shown.current !== convert.sheetId) return;
          convert.onJobCreated(job.job_id, job.requested_pages ?? [convert.pageIndex]);
        },
        onError: (error) => fail(cadErrorText(error)),
        onSettled: () => {
          launching.current = false;
        },
      },
    );
  };

  return {
    pending: create.isPending,
    problem: problem !== null && problem.sheet === sheet ? problem.text : null,
    launch,
  };
};
