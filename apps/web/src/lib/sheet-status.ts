import type { BadgeTone } from '@/components/ui';

/** Состояние открытого листа одним словом: теми же словами подписаны группы списка листов. */

export interface ISheetStatus {
  readonly label: string;
  readonly tone: BadgeTone;
}

export const SHEET_STATUS: Readonly<
  Record<'review' | 'failed' | 'running' | 'reviewed' | 'rest', ISheetStatus>
> = {
  review: { label: 'Не проверен', tone: 'warning' },
  failed: { label: 'С ошибкой', tone: 'danger' },
  running: { label: 'Считается', tone: 'accent' },
  reviewed: { label: 'Принят', tone: 'success' },
  rest: { label: 'Не обработан', tone: 'neutral' },
};

/** Открыт не последний прогон листа: решение по листу относится не к тому, что на экране. */
export const OLD_RUN_STATUS: ISheetStatus = { label: 'Прежний прогон', tone: 'warning' };
