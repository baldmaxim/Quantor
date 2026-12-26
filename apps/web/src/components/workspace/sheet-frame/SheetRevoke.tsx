'use client';

import type { FC } from 'react';

import { CadMepRevoke } from '@/components/cad/mep/CadMepRevoke';
import { Button } from '@/components/ui';
import type { IWorkspaceCadMep, IWorkspaceCadMonolith } from '@/components/workspace/cad/types';

interface ISheetRevokeProps {
  /** Лист КР: решение стоит на его контурах. */
  readonly mask: IWorkspaceCadMonolith | null;
  /** Лист АР: решение стоит на показанном виде. */
  readonly mep: IWorkspaceCadMep | null;
}

const LABEL = 'Вернуть на проверку';
const ROUTES_BLOCK = 'По этой приёмке приняты трассы: сначала отзовите принятие трасс';

/** Отзыв приёмки у принятого листа. */
export const SheetRevoke: FC<ISheetRevokeProps> = ({ mask, mep }) => {
  if (mask) {
    const busy = mask.updating || mask.jobActive === true || !!mask.review?.draft;
    return (
      <Button
        className="max-lg:h-[44px]"
        disabled={busy}
        onClick={() => mask.onSetStatus('needs_review')}
      >
        {LABEL}
      </Button>
    );
  }
  if (!mep?.approval) return null;
  const { approval } = mep;
  if (mep.routeJobs.some((route) => route.accepted && route.approval_id === approval.id)) {
    return (
      <Button className="max-lg:h-[44px]" disabled title={ROUTES_BLOCK}>
        {LABEL}
      </Button>
    );
  }
  return (
    <CadMepRevoke
      params={mep.parent}
      decision={approval}
      label={LABEL}
      consequence="Трассы по этому виду больше нельзя будет строить и принимать, пока вид не принят заново. Запись о приёмке сохранится."
    />
  );
};
