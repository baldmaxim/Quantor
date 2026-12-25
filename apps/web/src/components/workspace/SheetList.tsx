'use client';

import type { CadPipelineSheetRead, CadSheetFloorTitle } from '@quantor/api-client';
import { useEffect, useRef, type FC } from 'react';

import { StatusBadge, cx, type BadgeTone } from '@/components/ui';
import { formatFloorTitle, formatFloorTitleFull } from '@/lib/cad/floor-title';
import { opensInNewTab } from '@/lib/viewer/sheet-tabs';

export interface ISheetListPage {
  id: string;
  index: number;
  label: string | null;
  /** Заголовок плана из CAD (корпус, секция, этаж); нет - лист подписан номером. */
  floorTitle?: CadSheetFloorTitle | null;
  /** Название листа из штампа распознавалки; нет штампа - null. */
  title?: string | null;
  regionCount: number;
  /** Состояние листа из конвейера CAD; `null` - конвейера нет или он ещё не прочитан. */
  state: CadPipelineSheetRead['state'] | null;
  /** Разметка маски монолита КР листа; `null` или нет — масок нет. */
  monolith?: { readonly status: string; readonly hasMasks: boolean } | null;
}

const monolithBadgeOf = (
  monolith: ISheetListPage['monolith'],
): { readonly label: string; readonly tone: BadgeTone } | null => {
  if (!monolith?.hasMasks) return null;
  switch (monolith.status) {
    case 'approved':
      return { label: 'Принят КР', tone: 'success' };
    case 'needs_review':
      return { label: 'Проверка КР', tone: 'warning' };
    case 'ready':
      return { label: 'Размечен КР', tone: 'accent' };
    default:
      return null;
  }
};

export type SheetGroup = 'review' | 'failed' | 'running' | 'reviewed' | 'rest';

const GROUP_OF_STATE: Readonly<Record<CadPipelineSheetRead['state'], SheetGroup>> = {
  done: 'reviewed',
  review: 'review',
  failed: 'failed',
  running: 'running',
  idle: 'rest',
};

/**
 * Группа листа в списке - одно правило на список, строку листа и счётчик «проверено N из M».
 * Состояние определяет сервер. На листе с масками КР решают по маскам: пока их не приняли, лист ждёт.
 */
export const sheetGroupOf = ({ state, monolith }: ISheetListPage): SheetGroup => {
  if (monolith?.hasMasks) return monolith.status === 'approved' ? 'reviewed' : 'review';
  return state ? GROUP_OF_STATE[state] : 'rest';
};

/** Сколько листов ждут или уже получили решение и сколько из них проверено. */
export const reviewProgress = (
  pages: readonly ISheetListPage[],
): { readonly done: number; readonly total: number } => ({
  done: pages.filter((page) => sheetGroupOf(page) === 'reviewed').length,
  total: pages.filter((page) => sheetGroupOf(page) !== 'rest').length,
});

const GROUPS: readonly { readonly id: SheetGroup; readonly label: string }[] = [
  { id: 'review', label: 'Не проверены' },
  { id: 'failed', label: 'С ошибкой' },
  { id: 'running', label: 'Считаются' },
  { id: 'reviewed', label: 'Приняты' },
  { id: 'rest', label: 'Не обработаны' },
];

interface ISheetListProps {
  pages: readonly ISheetListPage[];
  activeIndex: number;
  /** `newTab` - Ctrl (Cmd) с щелчком или средняя кнопка: лист открывается в новой вкладке. */
  onSelect: (index: number, newTab: boolean) => void;
}

/**
 * Список листов.
 *
 * Показываются только видимые строки: у документа их 77, и держать в разметке все
 * вместе с миниатюрами значило бы рисовать весь документ ради панели шириной 264 px.
 * Листы сгруппированы по решению человека, внутри группы - по порядку документа. «Распознан» — есть регионы.
 * Ctrl + щелчок и средняя кнопка открывают лист в новой вкладке.
 */
export const SheetList: FC<ISheetListProps> = ({ pages, activeIndex, onSelect }) => {
  const container = useRef<HTMLDivElement>(null);

  // Группы приходят позже самих листов: открытый лист переезжает и не должен пропасть из виду.
  const active = pages.find((page) => page.index === activeIndex);
  const activeGroup = active ? sheetGroupOf(active) : null;
  useEffect(() => {
    container.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, activeGroup]);

  if (pages.length === 0) {
    return <p className="p-[var(--s-4)] text-xs text-muted">Листов пока нет.</p>;
  }

  const groups = GROUPS.map((group) => ({
    ...group,
    pages: pages.filter((page) => sheetGroupOf(page) === group.id),
  })).filter((group) => group.pages.length > 0);
  // Ни один лист не обработан: делить нечего, список остаётся сплошным.
  const grouped = groups.some((group) => group.id !== 'rest');

  return (
    <div ref={container} className="flex flex-col pb-[var(--s-4)]">
      {groups.map((group) => (
        <section
          key={group.id}
          aria-label={grouped ? group.label : undefined}
          className="flex flex-col"
        >
          {grouped && (
            <h2 className="flex items-baseline justify-between px-[var(--s-4)] pt-[var(--s-5)] pb-[var(--s-2)] text-xs font-semibold">
              {group.label}
              <span className="tabular font-normal text-muted">{group.pages.length}</span>
            </h2>
          )}
          {group.pages.map((page) => {
            const recognized = page.regionCount > 0;
            const monolithBadge = monolithBadgeOf(page.monolith);
            const floorTitle = formatFloorTitle(page.floorTitle, '');
            // Этаж из CAD точнее названия из штампа: штамп показывается, только если этажа нет.
            const caption = floorTitle !== '' ? floorTitle : (page.title ?? '');
            return (
              <button
                key={page.id}
                type="button"
                aria-current={page.index === activeIndex}
                title="Ctrl + щелчок или средняя кнопка — открыть в новой вкладке"
                onClick={(event) => onSelect(page.index, opensInNewTab(event))}
                // Средняя кнопка: без этого браузер включает автопрокрутку вместо щелчка.
                onMouseDown={(event) => {
                  if (event.button === 1) event.preventDefault();
                }}
                onAuxClick={(event) => {
                  if (event.button !== 1) return;
                  event.preventDefault();
                  onSelect(page.index, true);
                }}
                className={cx(
                  'flex min-h-[var(--h-row-tree)] items-center gap-[var(--s-3)] px-[var(--s-4)] py-[var(--s-1)] text-left text-xs transition-colors',
                  page.index === activeIndex
                    ? 'bg-accent-soft text-text'
                    : 'text-muted hover:bg-surface-muted hover:text-text',
                )}
              >
                {/* Длинная метка листа обрезается: иначе строка растёт в высоту и теснит ярлыки. */}
                <span
                  className="tabular min-w-[28px] max-w-[64px] flex-none truncate"
                  title={page.label ?? undefined}
                >
                  {page.label ?? page.index + 1}
                </span>
                {/* Номер листа первым, этаж — следом: нумерация в списке не прерывается. */}
                <span
                  className="line-clamp-2 min-w-0 flex-1"
                  title={formatFloorTitleFull(page.floorTitle) ?? page.title ?? undefined}
                >
                  Лист {page.index + 1}
                  {caption !== '' && <span className="text-text"> · {caption}</span>}
                </span>
                {recognized && (
                  <span className="tabular flex-none text-micro text-muted">
                    {page.regionCount}
                  </span>
                )}
                {(recognized || monolithBadge !== null) && (
                  <span className="flex flex-none flex-wrap items-center justify-end gap-[var(--s-2)]">
                    {monolithBadge !== null && (
                      <StatusBadge tone={monolithBadge.tone} dot={false}>
                        {monolithBadge.label}
                      </StatusBadge>
                    )}
                    {recognized && monolithBadge === null && (
                      <StatusBadge tone="success" dot={false}>
                        Распознан
                      </StatusBadge>
                    )}
                  </span>
                )}
              </button>
            );
          })}
        </section>
      ))}
    </div>
  );
};
