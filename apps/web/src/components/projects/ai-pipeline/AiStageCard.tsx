'use client';

import type { AiStageSummary } from '@quantor/api-client';
import type { FC, ReactNode } from 'react';

import { type BadgeTone, cx, StatusBadge } from '@/components/ui';
import { IconChevronRight } from '@/components/ui/icons';

import {
  costText,
  stageBadge,
  stageDisplay,
  stagePercent,
  stageProgressText,
} from './aiPipelineView';

/** Карточка одного этапа: номер-бейдж, название, прогресс-бар, статус, расход, действия и раскрытие. */

export interface IAiStageCardProps {
  readonly stage: AiStageSummary;
  readonly expanded: boolean;
  readonly panelId: string;
  readonly onToggle: () => void;
  readonly actions?: ReactNode;
  readonly isFirst?: boolean;
  readonly isLast?: boolean;
  readonly prevDone?: boolean;
}

const STEP_NUM_STYLES: Readonly<Record<BadgeTone, string>> = {
  success: 'bg-success text-surface border-success',
  accent: 'bg-accent-soft text-accent border-accent',
  warning: 'bg-warning-soft text-warning border-warning',
  danger: 'bg-danger-soft text-danger border-danger',
  neutral: 'bg-surface-muted text-muted border-border-strong',
};

const BAR_FILL_STYLES: Readonly<Record<BadgeTone, string>> = {
  success: 'bg-success',
  accent: 'bg-accent',
  warning: 'bg-warning',
  danger: 'bg-danger',
  neutral: 'bg-border-strong',
};

const TOP_ACCENT_STYLES: Readonly<Record<BadgeTone, string>> = {
  success: 'bg-success/80',
  accent: 'bg-accent',
  warning: 'bg-warning/80',
  danger: 'bg-danger/80',
  neutral: 'bg-transparent',
};

export const AiStageCard: FC<IAiStageCardProps> = ({
  stage,
  expanded,
  panelId,
  onToggle,
  actions,
  isFirst = false,
  isLast = false,
  prevDone = false,
}) => {
  const badge = stageBadge(stage);
  const display = stageDisplay(stage);
  const percent = stagePercent(stage);
  const cost = costText(stage);
  const isDone = badge.tone === 'success';
  const isRunning = stage.status === 'running';

  return (
    <li
      data-testid={`ai-stage-${stage.stage}`}
      className={cx(
        'relative flex min-w-0 flex-1 flex-col gap-[var(--s-3)] px-[var(--s-5)] pt-[var(--s-4)] pb-[var(--s-4)] transition-colors',
        expanded ? 'bg-surface-raised/60' : 'hover:bg-surface-muted/30',
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          'pointer-events-none absolute inset-x-0 top-0 h-[2px]',
          TOP_ACCENT_STYLES[badge.tone],
        )}
      />

      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={onToggle}
        className="group flex min-h-[44px] w-full flex-col gap-[var(--s-2)] text-left"
      >
        <div className="flex w-full items-center gap-[var(--s-3)]">
          <div className="relative flex flex-none items-center">
            {!isFirst && (
              <span
                aria-hidden="true"
                className={cx(
                  'pointer-events-none hidden h-[2px] w-[var(--s-5)] -ml-[var(--s-5)] md:block',
                  prevDone ? 'bg-success/70' : 'bg-border',
                )}
              />
            )}
            <span
              className={cx(
                'relative z-10 flex size-6 flex-none items-center justify-center rounded-full border text-xs font-semibold tabular',
                STEP_NUM_STYLES[badge.tone],
              )}
            >
              {isRunning && (
                <span
                  aria-hidden="true"
                  className="absolute inset-0 rounded-full border border-accent motion-safe:animate-ping opacity-40"
                />
              )}
              {isDone ? (
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="size-3.5"
                >
                  <path d="M3.5 8.5l3 3 6-7" />
                </svg>
              ) : (
                stage.stage
              )}
            </span>
          </div>

          <span className="text-micro font-semibold tracking-[0.04em] text-muted uppercase">
            Этап {stage.stage}
          </span>

          {!isLast && (
            <span
              aria-hidden="true"
              className={cx(
                'hidden h-[2px] flex-1 rounded-full md:block',
                isDone ? 'bg-success/50' : 'bg-border/70',
              )}
            />
          )}

          <IconChevronRight
            className={cx(
              'ml-auto flex-none text-muted transition-transform duration-150 group-hover:text-text motion-reduce:transition-none',
              expanded && 'rotate-90 text-text',
            )}
          />
        </div>

        <div className="min-w-0">
          <span className="block text-sm leading-snug font-medium text-text [overflow-wrap:anywhere]">
            {display.title}
          </span>
          {display.subtitle && (
            <span className="mt-0.5 block text-xs leading-snug text-muted [overflow-wrap:anywhere]">
              {display.subtitle}
            </span>
          )}
        </div>
      </button>

      <div className="flex flex-col gap-[var(--s-2)]">
        <div
          className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted"
          aria-hidden="true"
        >
          <div
            className={cx(
              'h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none',
              BAR_FILL_STYLES[badge.tone],
              isRunning && 'motion-safe:animate-pulse',
            )}
            style={{ width: `${isRunning && percent === 0 ? 15 : percent}%` }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-[var(--s-2)]">
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
          <span className="font-mono text-xs text-muted tabular">{stageProgressText(stage)}</span>
        </div>
      </div>

      {cost && <p className="m-0 font-mono text-micro text-muted tabular">Расход ИИ: {cost}</p>}

      {actions && <div className="mt-auto pt-[var(--s-1)]">{actions}</div>}
    </li>
  );
};
