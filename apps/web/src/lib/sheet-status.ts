import type { CadPipelineSheetRead } from '@quantor/api-client';

import type { BadgeTone } from '@/components/ui';

/** Состояние открытого листа одним словом: теми же словами подписаны группы списка листов. */

export interface ISheetStatus {
  readonly label: string;
  readonly tone: BadgeTone;
}

export type SheetGroup = 'review' | 'failed' | 'running' | 'reviewed' | 'rest';

export const GROUP_OF_STATE: Readonly<Record<CadPipelineSheetRead['state'], SheetGroup>> = {
  done: 'reviewed',
  review: 'review',
  failed: 'failed',
  running: 'running',
  idle: 'rest',
};

export const SHEET_STATUS: Readonly<Record<SheetGroup, ISheetStatus>> = {
  review: { label: 'Не проверен', tone: 'warning' },
  failed: { label: 'С ошибкой', tone: 'danger' },
  running: { label: 'Считается', tone: 'accent' },
  reviewed: { label: 'Принят', tone: 'success' },
  rest: { label: 'Не обработан', tone: 'neutral' },
};

/** Подпись состояния листа, общая для списка, строки листа и страницы документа. */
export const sheetStatusOf = (state: CadPipelineSheetRead['state']): ISheetStatus =>
  SHEET_STATUS[GROUP_OF_STATE[state]];

/** Открыт не последний прогон листа: решение по листу относится не к тому, что на экране. */
export const OLD_RUN_STATUS: ISheetStatus = { label: 'Прежний прогон', tone: 'warning' };
