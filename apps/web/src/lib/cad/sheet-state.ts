import type { CadMonolithSheetRead, CadPipelineSheetRead } from '@quantor/api-client';

export type SheetState = CadPipelineSheetRead['state'];

/** Строка маски КР листа; `null` - строки нет. */
export type SheetMask = Pick<CadMonolithSheetRead, 'has_masks'> & { readonly mask_status: string };

/**
 * Одно состояние листа по CAD и маскам КР; на сервере то же правило - `merged_state`. Первое подходящее:
 * 1. есть маски, `approved` - `done`: «принят» решает только человек;
 * 2. есть маски, любой другой статус, в том числе `ready`, - `review`;
 * 3. масок нет, работа CAD есть - состояние CAD;
 * 4. масок нет, строка КР `failed` - `failed`;
 * 5. масок нет, строка КР есть, задание тома КР в очереди или идёт - `running`;
 * 6. остальное - `idle`.
 */
export const mergedSheetState = (
  cad: SheetState | null,
  mask: SheetMask | null,
  volumeRunning: boolean,
): SheetState => {
  if (mask?.has_masks) return mask.mask_status === 'approved' ? 'done' : 'review';
  if (cad !== null && cad !== 'idle') return cad;
  if (mask?.mask_status === 'failed') return 'failed';
  return mask !== null && volumeRunning ? 'running' : 'idle';
};

/** Состояние решила строка КР (правила 1, 2, 4, 5): подробности этапов CAD к нему не относятся. */
export const isStateByMask = (
  cad: SheetState | null,
  mask: SheetMask | null,
  volumeRunning: boolean,
): boolean =>
  mask !== null &&
  (mask.has_masks ||
    ((cad ?? 'idle') === 'idle' && mergedSheetState(cad, mask, volumeRunning) !== 'idle'));
