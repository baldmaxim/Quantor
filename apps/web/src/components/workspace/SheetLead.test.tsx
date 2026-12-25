import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { SheetLead } from './SheetLead';

const mount = (patch: Partial<ComponentProps<typeof SheetLead>> = {}) => {
  const props: ComponentProps<typeof SheetLead> = {
    place: 'АР1.1, лист 7',
    caption: '',
    status: null,
    progress: { done: 2, total: 5 },
    onPrevious: vi.fn(),
    onNext: vi.fn(),
    ...patch,
  };
  render(<SheetLead {...props} />);
  return props;
};

const button = (name: string) => screen.getByRole('button', { name });

describe('SheetLead', () => {
  it('стрелки листают в обе стороны', () => {
    const { onPrevious, onNext } = mount();
    fireEvent.click(button('Предыдущий лист'));
    expect(onPrevious).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();
    fireEvent.click(button('Следующий лист'));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('на краю документа стрелка недоступна', () => {
    mount({ onPrevious: null });
    expect(button('Предыдущий лист')).toBeDisabled();
    expect(button('Следующий лист')).toBeEnabled();
  });

  it('название, состояние и счётчик проверенных', () => {
    mount({
      caption: 'План 14 этажа',
      status: { label: 'Не проверен', tone: 'warning' },
    });
    const title = screen.getByRole('heading', { name: 'АР1.1, лист 7. План 14 этажа' });
    expect(title).toHaveAttribute('title', 'АР1.1, лист 7. План 14 этажа');
    expect(screen.getByText('Не проверен')).toBeInTheDocument();
    expect(screen.getByText('проверено 2 из 5')).toBeInTheDocument();
  });

  it('ревизия видна подписью рядом с названием', () => {
    mount({ revision: '2' });
    expect(screen.getByText('ревизия 2')).toBeVisible();
  });

  it.each([null, undefined])('ревизия %s - подписи нет', (revision) => {
    mount({ revision });
    expect(screen.queryByText(/ревизия/)).toBeNull();
  });

  it('раздел документа - пометкой; не определился - пометки нет', () => {
    mount({ section: 'kr' });
    expect(screen.getByText('Раздел КР')).toBeInTheDocument();
  });

  it.each([null, 'other'] as const)('раздел %s - пометки нет', (section) => {
    mount({ section });
    expect(screen.queryByText(/Раздел/)).toBeNull();
  });

  it('без подписи - только место; проверять нечего - счётчика нет', () => {
    mount({ progress: { done: 0, total: 0 } });
    expect(screen.getByRole('heading', { name: 'АР1.1, лист 7' })).toBeInTheDocument();
    expect(screen.queryByText(/проверено/)).toBeNull();
  });
});
