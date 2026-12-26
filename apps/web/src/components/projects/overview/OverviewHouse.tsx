'use client';

import type { CadProjectFloorsRead } from '@quantor/api-client';
import { useState, type FC } from 'react';

import { SegmentedControl, Skeleton } from '@/components/ui';
import { defaultGroupKey } from '@/lib/overview/floor-groups';

import { HouseView } from './HouseView';
import { UnknownFloors } from './UnknownFloors';

interface IOverviewHouseProps {
  readonly projectId: string;
  /** `undefined` - ответ ещё не пришёл. */
  readonly floors: CadProjectFloorsRead | undefined;
  /** Запрос не удался: об ошибке говорит колонка справа, здесь - только пустое место. */
  readonly failed: boolean;
}

/** До трёх корпусов видно сразу кнопками, больше - списком: в строку они не поместятся. */
const MAX_BUTTONS = 3;

const SELECT =
  'h-[var(--h-ctl)] max-w-full rounded-[var(--radius-sm)] border border-border-control bg-surface px-[var(--s-4)] text-sm max-lg:h-[44px] max-lg:text-lg';

const Placeholder: FC<{ readonly text: string }> = ({ text }) => (
  <p className="m-auto max-w-[34ch] px-[var(--s-5)] text-center text-md text-muted">{text}</p>
);

/** Левая половина «Обзора»: дом выбранного корпуса или листы, у которых этаж не известен. */
export const OverviewHouse: FC<IOverviewHouseProps> = ({ projectId, floors, failed }) => {
  const [picked, setPicked] = useState<string | null>(null);

  if (floors === undefined) {
    if (failed) return <Placeholder text="Нет данных об этажах" />;
    return (
      <div role="status" aria-label="Загружаются этажи" className="flex flex-1 p-[var(--s-7)]">
        <Skeleton className="m-auto h-full max-h-[620px] w-[46%] rounded-[var(--radius-md)]" />
      </div>
    );
  }

  const { groups, unknown_floor: unknown } = floors;
  if (groups.length === 0) {
    return unknown.length > 0 ? (
      <UnknownFloors projectId={projectId} sheets={unknown} />
    ) : (
      <Placeholder text="Дом появится, когда в файлах найдутся планы этажей" />
    );
  }

  const key = groups.some((group) => group.key === picked)
    ? picked
    : defaultGroupKey(groups, floors.next_review);
  const group = groups.find((item) => item.key === key) ?? groups[0];
  const options = groups.map((item) => ({ value: item.key, label: item.label }));

  return (
    <>
      {groups.length > 1 && (
        <div className="flex flex-none justify-center px-[var(--s-5)] pt-[var(--s-5)]">
          {groups.length <= MAX_BUTTONS ? (
            <SegmentedControl
              label="Корпус"
              layout="wrap"
              value={key ?? ''}
              options={options}
              onChange={setPicked}
              className="h-auto [&>button]:min-h-[36px] max-lg:[&>button]:min-h-[44px]"
            />
          ) : (
            <select
              aria-label="Корпус"
              value={key ?? ''}
              onChange={(event) => setPicked(event.target.value)}
              className={SELECT}
            >
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {group && <HouseView key={group.key} projectId={projectId} group={group} />}
      {unknown.length > 0 && <UnknownFloors projectId={projectId} sheets={unknown} compact />}
    </>
  );
};
