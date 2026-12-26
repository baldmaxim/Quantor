'use client';

import { useEffect, useRef } from 'react';

import { useCompact } from '@/lib/use-compact';
import { useHydrated } from '@/lib/use-hydrated';
import { useWorkspaceStore } from '@/store/workspace';

/** Признак ссылки «Новое на листе»: `?new=remark`. */
export const NEW_PARAM = 'new';
export const NEW_REMARK = 'remark';

interface INewRemarkLinkInput {
  /** Значение `?new=` из адреса. */
  readonly param: string | null;
  /** Лист прочитан: раздел замечаний уже есть на панели. */
  readonly ready: boolean;
  /** Убрать признак из адреса; функция стабильна между рендерами. */
  readonly onConsumed: () => void;
}

/**
 * Ссылка «Новое на листе»: на узком экране правая панель закрыта, поэтому открывается сама, один раз.
 * На широком раздел виден и так. Признак убирается в обоих случаях.
 */
export const useNewRemarkLink = ({ param, ready, onConsumed }: INewRemarkLinkInput): void => {
  // До конца гидрации ширина неизвестна: телефон считался бы широким экраном.
  const hydrated = useHydrated();
  const compact = useCompact();
  const applied = useRef(false);
  useEffect(() => {
    if (param !== NEW_REMARK) {
      applied.current = false;
      return;
    }
    if (!hydrated || !ready) return;
    if (!applied.current && compact) useWorkspaceStore.getState().openRight();
    applied.current = true;
    // Пока признак в адресе, просьба повторяется: одновременная замена адреса могла её затереть.
    onConsumed();
  }, [param, hydrated, compact, ready, onConsumed]);
};
