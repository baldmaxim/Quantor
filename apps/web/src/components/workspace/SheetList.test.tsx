import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { SheetList, reviewProgress, sheetGroupOf, type ISheetListPage } from './SheetList';

/** Список листов: состояние листа говорит заголовок секции, у строки - только «Распознан» и раздел. */

const page = (overrides: Partial<ISheetListPage> = {}): ISheetListPage => ({
  id: 'sheet-1',
  index: 0,
  label: null,
  regionCount: 0,
  state: null,
  ...overrides,
});

beforeAll(() => {
  // jsdom не реализует scrollIntoView.
  Element.prototype.scrollIntoView = vi.fn();
});

const approvedMask = { status: 'approved', hasMasks: true } as const;

/** Подписи строк секции; секции нет - тест падает на её поиске. */
const rowsOf = (name: string): (string | null)[] =>
  within(screen.getByRole('region', { name }))
    .getAllByRole('button')
    .map((row) => row.textContent);

describe('sheetGroupOf и reviewProgress', () => {
  it.each([
    ['ждёт проверки', page({ state: 'review' }), 'review'],
    ['принят', page({ state: 'done' }), 'reviewed'],
    ['с ошибкой', page({ state: 'failed' }), 'failed'],
    ['считается', page({ state: 'running' }), 'running'],
    ['не запускался', page({ state: 'idle', regionCount: 3 }), 'rest'],
    ['конвейер ещё не прочитан', page({ state: null }), 'rest'],
    ['маска КР принята при любом состоянии', page({ monolith: approvedMask }), 'reviewed'],
    [
      'принято по CAD, маска КР нет',
      page({ state: 'done', monolith: { status: 'ready', hasMasks: true } }),
      'review',
    ],
    [
      'неразобранная маска КР во время расчёта',
      page({ state: 'running', monolith: { status: 'needs_review', hasMasks: true } }),
      'review',
    ],
    [
      'маска без разметки не ждёт решения',
      page({ state: 'idle', monolith: { status: 'ready', hasMasks: false } }),
      'rest',
    ],
    [
      'маска без разметки: решает состояние сервера',
      page({ state: 'failed', monolith: { status: 'approved', hasMasks: false } }),
      'failed',
    ],
    [
      'задание тома КР идёт, контуров и работы CAD нет',
      page({ monolith: { status: 'pending', hasMasks: false, volumeRunning: true } }),
      'running',
    ],
    [
      'отказ КР без контуров, CAD не запускался',
      page({ state: 'idle', monolith: { status: 'failed', hasMasks: false } }),
      'failed',
    ],
  ] as const)('%s', (_name, sheet, group) => {
    expect(sheetGroupOf(sheet)).toBe(group);
  });

  it('счётчик: принятые из всех, кроме необработанных; ошибка и расчёт в знаменателе', () => {
    expect(
      reviewProgress([
        page({ state: 'done' }),
        page({ state: 'review' }),
        page({ monolith: approvedMask }),
        page({ state: 'failed' }),
        page({ state: 'running' }),
        page({ state: 'idle' }),
        page(),
      ]),
    ).toEqual({ done: 2, total: 5 });
    expect(reviewProgress([page()])).toEqual({ done: 0, total: 0 });
  });
});

describe('SheetList', () => {
  it('листы разложены по секциям в порядке решения, с числом в заголовке', () => {
    render(
      <SheetList
        pages={[
          page({ id: 'a', index: 0 }),
          page({ id: 'b', index: 1, state: 'done' }),
          page({ id: 'c', index: 2, state: 'review' }),
          page({ id: 'd', index: 3, state: 'failed' }),
          page({ id: 'e', index: 4, state: 'review' }),
          page({ id: 'f', index: 5, state: 'running' }),
        ]}
        activeIndex={0}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getAllByRole('heading', { level: 2 }).map((item) => item.textContent)).toEqual([
      'Не проверены2',
      'С ошибкой1',
      'Считаются1',
      'Приняты1',
      'Не обработаны1',
    ]);
    expect(rowsOf('Не проверены')).toEqual(['3Лист 3', '5Лист 5']);
    expect(rowsOf('С ошибкой')).toEqual(['4Лист 4']);
    expect(rowsOf('Считаются')).toEqual(['6Лист 6']);
    expect(rowsOf('Приняты')).toEqual(['2Лист 2']);
    expect(rowsOf('Не обработаны')).toEqual(['1Лист 1']);
  });

  it('открытый лист сменил группу - список снова прокручивается к нему', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const list = (state: ISheetListPage['state'], otherState: ISheetListPage['state']) => (
      <SheetList
        pages={[page({ id: 'a', index: 0, state }), page({ id: 'b', index: 1, state: otherState })]}
        activeIndex={0}
        onSelect={vi.fn()}
      />
    );
    const { rerender } = render(list(null, null));
    expect(scroll).toHaveBeenCalledTimes(1);
    // Переехал другой лист: открытый на месте, прокручивать незачем.
    rerender(list(null, 'done'));
    expect(scroll).toHaveBeenCalledTimes(1);
    rerender(list('running', 'done'));
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(scroll.mock.contexts.at(-1)).toHaveAttribute('aria-current', 'true');
    rerender(list('review', 'done'));
    expect(scroll).toHaveBeenCalledTimes(3);
  });

  it('пустая секция не показывается; ярлыков «CAD», «На проверку», «Принят» у строк нет', () => {
    render(
      <SheetList
        pages={[
          page({ id: 'a', index: 0, state: 'done' }),
          page({ id: 'b', index: 1, state: 'review' }),
        ]}
        activeIndex={0}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.queryByRole('region', { name: 'С ошибкой' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Не обработаны' })).toBeNull();
    for (const text of ['CAD', 'На проверку', 'Принят', 'Одобрен']) {
      expect(screen.queryByText(text)).toBeNull();
    }
    expect(screen.queryByText(/Одобрено листов/)).toBeNull();
  });

  it('ни один лист не обработан: список сплошной, без групп', () => {
    render(
      <SheetList
        pages={[page({ id: 'a', index: 0, regionCount: 5 }), page({ id: 'b', index: 1 })]}
        activeIndex={0}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.getAllByText('Распознан')).toHaveLength(1);
  });

  it('клик по листу вызывает onSelect с индексом', async () => {
    const onSelect = vi.fn();
    render(
      <SheetList
        pages={[page({ id: 'a', index: 0 }), page({ id: 'b', index: 3 })]}
        activeIndex={0}
        onSelect={onSelect}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Лист 4/ }));
    expect(onSelect).toHaveBeenCalledWith(3, false);
  });

  it('Ctrl + щелчок и средняя кнопка открывают лист в новой вкладке', async () => {
    const onSelect = vi.fn();
    render(
      <SheetList
        pages={[page({ id: 'a', index: 0 }), page({ id: 'b', index: 3 })]}
        activeIndex={0}
        onSelect={onSelect}
      />,
    );
    const user = userEvent.setup();
    const target = screen.getByRole('button', { name: /Лист 4/ });
    await user.keyboard('{Control>}');
    await user.click(target);
    await user.keyboard('{/Control}');
    expect(onSelect).toHaveBeenLastCalledWith(3, true);

    onSelect.mockClear();
    await user.pointer({ keys: '[MouseMiddle]', target });
    expect(onSelect).toHaveBeenCalledWith(3, true);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('у листа с заголовком плана этаж идёт после номера листа', () => {
    render(
      <SheetList
        pages={[
          page({
            id: 'a',
            index: 81,
            label: '82',
            floorTitle: { corps: '9', section: '3', floors: ['14'] },
          }),
          page({ id: 'b', index: 0 }),
        ]}
        activeIndex={0}
        onSelect={vi.fn()}
      />,
    );
    const named = screen.getByTitle('Корпус 9, секция 3, 14 этаж');
    expect(named).toHaveTextContent(/^Лист 82 · К9 · С3 · 14 эт\.$/);
    expect(screen.getByText('82')).toBeInTheDocument();
    // Лист без заголовка подписан по-прежнему.
    expect(screen.getByText('Лист 1')).toBeInTheDocument();
  });

  it('без этажа из CAD после номера показывается название из штампа', () => {
    render(
      <SheetList
        pages={[
          page({ id: 'a', index: 49, title: 'План -2 этажа на отм. -6.600' }),
          page({
            id: 'b',
            index: 81,
            title: 'План 14 этажа',
            floorTitle: { corps: '9', section: '3', floors: ['14'] },
          }),
        ]}
        activeIndex={0}
        onSelect={vi.fn()}
      />,
    );
    const stamped = screen.getByTitle('План -2 этажа на отм. -6.600');
    expect(stamped).toHaveTextContent(/^Лист 50 · План -2 этажа на отм\. -6\.600$/);
    // Этаж из CAD приоритетнее штампа.
    const cad = screen.getByTitle('Корпус 9, секция 3, 14 этаж');
    expect(cad).toHaveTextContent(/^Лист 82 · К9 · С3 · 14 эт\.$/);
    expect(screen.queryByText(/План 14 этажа/)).not.toBeInTheDocument();
  });

  it('состояние листа с маской КР говорит секция: своего ярлыка и «Распознан» у строки нет', () => {
    render(
      <SheetList
        pages={[
          page({
            id: 'a',
            index: 0,
            regionCount: 4,
            monolith: { status: 'ready', hasMasks: true },
          }),
          page({
            id: 'b',
            index: 1,
            regionCount: 2,
            state: 'done',
            monolith: { status: 'approved', hasMasks: true },
          }),
          page({
            id: 'c',
            index: 2,
            monolith: { status: 'needs_review', hasMasks: true },
          }),
          page({
            id: 'd',
            index: 3,
            regionCount: 3,
            monolith: { status: 'ready', hasMasks: false },
          }),
        ]}
        activeIndex={0}
        onSelect={vi.fn()}
      />,
    );
    // `ready` - движок построил маски, человек их не принимал.
    expect(rowsOf('Не проверены')).toEqual(['1Лист 14', '3Лист 3']);
    expect(rowsOf('Приняты')).toEqual(['2Лист 22']);
    expect(screen.queryByText(/КР/)).toBeNull();
    // Только лист без маски (hasMasks: false) остаётся с нейтральным «Распознан».
    expect(screen.getAllByText('Распознан')).toHaveLength(1);
  });

  it('раздел документа - пометкой у каждой строки; не определился - пометки нет', () => {
    const pages = [
      page({ id: 'a', index: 0, monolith: approvedMask }),
      page({ id: 'b', index: 1, state: 'review' }),
    ];
    const { rerender } = render(
      <SheetList pages={pages} activeIndex={0} section="ar" onSelect={vi.fn()} />,
    );
    expect(screen.getAllByText('АР')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /Лист 2.*Раздел АР/ })).toBeInTheDocument();
    // По наличию маски раздел не угадывается.
    rerender(<SheetList pages={pages} activeIndex={0} section={null} onSelect={vi.fn()} />);
    expect(screen.queryByText(/Раздел/)).toBeNull();
  });
});
