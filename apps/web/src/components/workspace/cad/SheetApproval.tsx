'use client';

import type { FC, MouseEvent } from 'react';

import { Button } from '@/components/ui';

import type { IWorkspaceSheetApproval } from './types';

interface ISheetApprovalProps extends IWorkspaceSheetApproval {
  /** Геометрия вида ещё грузится. */
  loading: boolean;
  /** DXF вида наложен на лист: одобрять то, чего не видно, нельзя. */
  geometryShown: boolean;
  /** На листе несколько видов: принимается показанный вид, а не весь лист. */
  several?: boolean;
}

/** Второй щелчок двойного нажатия пришёлся бы уже на следующий лист, которого человек не видел. */
const single =
  (action: (event: MouseEvent) => void) =>
  (event: MouseEvent): void => {
    if (event.detail <= 1) action(event);
  };

/**
 * Решение по листу над чертежом: «Принять лист → лист 7». На кнопке сказано, что принимается и куда
 * ведёт переход. Отзыв и история решений остаются в «Трассах», сюда вынесено одно частое действие.
 */
export const SheetApproval: FC<ISheetApprovalProps> = ({
  reviewed,
  nextLabel,
  block,
  hasOpenRemarks,
  pending,
  error,
  justApproved,
  onApprove,
  onNext,
  onBack,
  onOpenRemarks,
  loading,
  geometryShown,
  canApprove = true,
  closes = [],
  hint = null,
  canSkip = false,
  several = false,
}) => {
  const subject = several ? 'вид' : 'лист';
  const reason =
    block ?? (loading || geometryShown ? null : 'Построенный чертёж не показан: принимать нечего.');
  const ready = !reviewed && canApprove && reason === null;
  return (
    <div
      tabIndex={-1}
      role="group"
      aria-label="Решение по листу"
      className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-[var(--s-4)] gap-y-[var(--s-2)]"
    >
      {justApproved !== null && (
        <span role="status" className="flex items-center gap-[var(--s-2)] text-xs text-muted">
          {justApproved}: принят
          <Button compact className="max-md:h-[44px]" onClick={onBack}>
            Вернуться
          </Button>
        </span>
      )}
      {error !== null && (
        <span role="alert" className="text-xs text-danger [overflow-wrap:anywhere]">
          {error}
        </span>
      )}
      {!reviewed && canApprove && reason !== null && (
        <span role="note" className="text-xs text-muted">
          {reason}
        </span>
      )}
      {ready && closes.length > 0 && (
        <div role="group" aria-label="Приёмка закроет замечания" className="min-w-0 text-xs">
          <strong className="text-warning">{`Приёмка закроет замечания · ${closes.length}`}</strong>
          <ul className="m-0 max-h-[72px] list-none overflow-auto overscroll-contain p-0 text-muted">
            {closes.map((text) => (
              <li key={text} className="[overflow-wrap:anywhere]">
                {text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {ready && hint !== null && <span className="text-xs text-muted">{hint}</span>}
      {!reviewed && canSkip && nextLabel !== null && (
        <Button className="max-md:h-[44px]" disabled={pending} onClick={single(onNext)}>
          {`Следующий: ${nextLabel}`}
        </Button>
      )}
      {!reviewed && hasOpenRemarks && (
        <Button className="max-md:h-[44px]" onClick={onOpenRemarks}>
          Открыть замечания
        </Button>
      )}
      {reviewed ? (
        nextLabel === null ? (
          <span className="text-xs text-muted">Непроверенных листов нет</span>
        ) : (
          <Button className="max-md:h-[44px]" onClick={single(onNext)}>
            {`Следующий: ${nextLabel}`}
          </Button>
        )
      ) : (
        canApprove && (
          <Button
            variant="primary"
            loading={pending}
            disabled={reason !== null || loading}
            className="max-md:h-[44px]"
            onClick={single((event) => {
              // Кнопка на время запроса недоступна и теряет фокус: он остаётся на блоке решения.
              event.currentTarget.closest<HTMLElement>('[role="group"]')?.focus();
              onApprove();
            })}
          >
            {nextLabel === null ? `Принять ${subject}` : `Принять ${subject} → ${nextLabel}`}
          </Button>
        )
      )}
    </div>
  );
};
