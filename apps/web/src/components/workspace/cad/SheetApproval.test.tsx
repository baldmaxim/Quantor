import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SheetApproval } from './SheetApproval';
import type { IWorkspaceSheetApproval } from './types';

const mount = (
  patch: Partial<IWorkspaceSheetApproval> = {},
  loading = false,
  geometryShown = true,
  several = false,
) => {
  const handlers = {
    onApprove: vi.fn(),
    onNext: vi.fn(),
    onBack: vi.fn(),
    onOpenRemarks: vi.fn(),
  };
  render(
    <SheetApproval
      reviewed={false}
      nextLabel="лист 7"
      block={null}
      hasOpenRemarks={false}
      pending={false}
      error={null}
      justApproved={null}
      loading={loading}
      geometryShown={geometryShown}
      several={several}
      {...handlers}
      {...patch}
    />,
  );
  return handlers;
};

describe('SheetApproval', () => {
  it('на кнопке сказано, что принимается и куда ведёт переход', () => {
    const { onApprove } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Принять лист → лист 7' }));
    expect(onApprove).toHaveBeenCalledTimes(1);
  });

  it('на листе несколько видов: принимается показанный вид, а не лист', () => {
    mount({}, false, true, true);
    expect(screen.getByRole('button', { name: 'Принять вид → лист 7' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Принять лист/ })).toBeNull();
  });

  it('непроверенных больше нет: на кнопке только принятие', () => {
    mount({ nextLabel: null });
    expect(screen.getByRole('button', { name: 'Принять лист' })).toBeEnabled();
  });

  it('геометрия ещё грузится: принять нельзя', () => {
    mount({}, true);
    expect(screen.getByRole('button', { name: /Принять лист/ })).toBeDisabled();
  });

  it('DXF на листе не показан: принять нельзя, причина названа', () => {
    mount({}, false, false);
    expect(screen.getByRole('button', { name: /Принять лист/ })).toBeDisabled();
    expect(screen.getByRole('note')).toHaveTextContent('Построенный чертёж не показан');
  });

  it('второй щелчок двойного нажатия не срабатывает: он пришёлся бы на следующий лист', () => {
    const { onApprove } = mount();
    const button = screen.getByRole('button', { name: /Принять лист/ });
    fireEvent.click(button, { detail: 1 });
    fireEvent.click(button, { detail: 2 });
    expect(onApprove).toHaveBeenCalledTimes(1);
  });

  it('открытые замечания: причина видна, замечания открываются отсюда', () => {
    const { onOpenRemarks } = mount({ block: 'Есть открытые замечания (2)', hasOpenRemarks: true });
    expect(screen.getByRole('button', { name: /Принять лист/ })).toBeDisabled();
    expect(screen.getByRole('note')).toHaveTextContent('Есть открытые замечания (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Открыть замечания' }));
    expect(onOpenRemarks).toHaveBeenCalledTimes(1);
  });

  it('проверенный вид: переход без принятия, а в конце - текст', () => {
    const { onNext, onApprove } = mount({ reviewed: true });
    fireEvent.click(screen.getByRole('button', { name: 'Следующий: лист 7' }));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onApprove).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Принять/ })).toBeNull();
  });

  it('пометка о принятом листе даёт вернуться; отказ сервера виден', () => {
    const { onBack } = mount({ justApproved: 'Лист 6', error: 'Не удалось' });
    expect(screen.getByRole('status')).toHaveTextContent('Лист 6: принят');
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Не удалось');
  });

  it('роль без права: кнопки и причины нет, состояние вида и замечания - есть', () => {
    mount({ canApprove: false, block: 'Есть открытые замечания (2)', hasOpenRemarks: true });
    expect(screen.queryByRole('button', { name: /Принять лист/ })).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByRole('button', { name: 'Открыть замечания' })).toBeEnabled();
  });

  it('после принятия фокус на блоке решения: кнопка на время запроса недоступна', () => {
    mount({ nextLabel: null });
    const approve = screen.getByRole('button', { name: 'Принять лист' });
    approve.focus();
    fireEvent.click(approve);
    expect(screen.getByRole('group', { name: 'Решение по листу' })).toHaveFocus();
  });

  it('приёмка КР перечисляет замечания, которые закроет, и предупреждает о томе', () => {
    const patch = { closes: ['№1 · Край плиты', '№3 · Проём'], hint: 'Том не перестроить.' };
    mount(patch);
    const list = screen.getByRole('group', { name: 'Приёмка закроет замечания' });
    expect(list).toHaveTextContent('№1 · Край плиты');
    expect(list).toHaveTextContent('№3 · Проём');
    expect(screen.getByText('Том не перестроить.')).toBeVisible();
    expect(screen.getByRole('button', { name: /Принять лист/ })).toBeEnabled();
  });

  it('роль без права не видит ни кнопки, ни списка закрываемых замечаний', () => {
    mount({ canApprove: false, closes: ['№1 · Край плиты'], hint: 'Том не перестроить.' });
    expect(screen.queryByRole('group', { name: 'Приёмка закроет замечания' })).toBeNull();
    expect(screen.queryByText('Том не перестроить.')).toBeNull();
    expect(screen.queryByRole('button', { name: /Принять/ })).toBeNull();
  });

  it('лист на доработке можно пропустить, не принимая', () => {
    const { onNext, onApprove } = mount({ canSkip: true, block: 'Сначала сверьте лист.' });
    fireEvent.click(screen.getByRole('button', { name: 'Следующий: лист 7' }));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onApprove).not.toHaveBeenCalled();
  });
});
