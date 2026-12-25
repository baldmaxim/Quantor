import { describe, expect, it } from 'vitest';

import { OLD_RUN_STATUS, SHEET_STATUS } from './sheet-status';

/** Состояние открытого листа одним словом: те же слова, что у групп списка листов. */

describe('SHEET_STATUS', () => {
  it.each([
    ['review', 'Не проверен', 'warning'],
    ['failed', 'С ошибкой', 'danger'],
    ['running', 'Считается', 'accent'],
    ['reviewed', 'Принят', 'success'],
    ['rest', 'Не обработан', 'neutral'],
  ] as const)('группа %s - «%s»', (group, label, tone) => {
    expect(SHEET_STATUS[group]).toEqual({ label, tone });
  });

  it('прежний прогон - предупреждение', () => {
    expect(OLD_RUN_STATUS).toEqual({ label: 'Прежний прогон', tone: 'warning' });
  });
});
