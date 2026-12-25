import type { CadProjectSummaryRead } from '@quantor/api-client';

import { plural } from '@/lib/format';

/**
 * Ход проверки листов проекта по серверной сводке CAD. Слова те же, что у групп списка листов
 * (`components/workspace/SheetList.tsx`): `done` - «Приняты», `review` - «Не проверены»,
 * `failed` - «С ошибкой», `idle` - «Не обработаны». Листы, что считаются сейчас, - отдельно.
 */

export type ProgressKey = 'done' | 'review' | 'failed' | 'running' | 'idle';

export interface IProgressSegment {
  readonly key: ProgressKey;
  readonly label: string;
  readonly count: number;
}

export type SheetCounts = Pick<
  CadProjectSummaryRead,
  | 'sheets_total'
  | 'sheets_done'
  | 'sheets_review'
  | 'sheets_failed'
  | 'sheets_running'
  | 'sheets_idle'
>;

export const progressSegments = (counts: SheetCounts): readonly IProgressSegment[] => {
  const segments: readonly IProgressSegment[] = [
    { key: 'done', label: 'Приняты', count: counts.sheets_done },
    { key: 'review', label: 'Не проверены', count: counts.sheets_review ?? 0 },
    { key: 'failed', label: 'С ошибкой', count: counts.sheets_failed },
    { key: 'running', label: 'Считаются', count: counts.sheets_running },
    { key: 'idle', label: 'Не обработаны', count: counts.sheets_idle },
  ];
  // Идущий расчёт - состояние временное: в спокойном проекте его в списке нет.
  return segments.filter((segment) => segment.key !== 'running' || segment.count > 0);
};

// После «из» - родительный падеж: «из 1 листа», «из 21 листа», «из 2 листов».
const OF_SHEETS_FORMS = ['листа', 'листов', 'листов'] as const;

/** Посчитан и принятый лист, и ждущий проверки: решение человека видно в счётчиках ниже. */
export const progressTitle = (counts: SheetCounts): string =>
  `Посчитано ${counts.sheets_done + (counts.sheets_review ?? 0)} из ${counts.sheets_total} ${plural(
    counts.sheets_total,
    OF_SHEETS_FORMS,
  )}`;
