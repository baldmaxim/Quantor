import { describe, expect, it } from 'vitest';

import { progressSegments, progressTitle, type SheetCounts } from './project-progress';

const counts = (patch: Partial<SheetCounts> = {}): SheetCounts => ({
  sheets_total: 36,
  sheets_done: 24,
  sheets_review: 6,
  sheets_failed: 2,
  sheets_running: 0,
  sheets_idle: 4,
  ...patch,
});

describe('ход проверки листов', () => {
  it('состояния теми же словами, что в списке листов; «Считаются» - только когда идут', () => {
    expect(progressSegments(counts()).map((s) => [s.label, s.count])).toEqual([
      ['Приняты', 24],
      ['Не проверены', 6],
      ['С ошибкой', 2],
      ['Не обработаны', 4],
    ]);
    expect(
      progressSegments(counts({ sheets_running: 3, sheets_idle: 1 })).map((s) => s.label),
    ).toContain('Считаются');
  });

  it('посчитаны и принятые, и ждущие проверки; склонение после «из»', () => {
    expect(progressTitle(counts())).toBe('Посчитано 30 из 36 листов');
    expect(progressTitle(counts({ sheets_done: 1, sheets_review: 0, sheets_total: 21 }))).toBe(
      'Посчитано 1 из 21 листа',
    );
    expect(progressTitle(counts({ sheets_done: 0, sheets_review: 0, sheets_total: 2 }))).toBe(
      'Посчитано 0 из 2 листов',
    );
  });
});
