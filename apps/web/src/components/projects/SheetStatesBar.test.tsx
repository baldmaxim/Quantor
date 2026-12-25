import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ChangePop } from './ChangePop';
import { SheetStatesBar } from './SheetStatesBar';

const segments = (running: number) => [
  { key: 'review' as const, label: 'Не проверены', count: 4 },
  { key: 'running' as const, label: 'Считаются', count: running },
];

describe('движение на главной проекта', () => {
  it('блик идёт только у главной полосы и только пока листы считаются', () => {
    const { rerender } = render(<SheetStatesBar segments={segments(1)} className="" live />);
    expect(screen.getByTestId('states-sheen')).toBeInTheDocument();
    rerender(<SheetStatesBar segments={segments(0)} className="" live />);
    expect(screen.queryByTestId('states-sheen')).toBeNull();
    rerender(<SheetStatesBar segments={segments(1)} className="" />);
    expect(screen.queryByTestId('states-sheen')).toBeNull();
  });

  it('число всплывает при смене, а не при первом показе', () => {
    const { rerender } = render(<ChangePop value={1}>1</ChangePop>);
    expect(screen.getByText('1')).not.toHaveClass('animate-rise');
    rerender(<ChangePop value={2}>2</ChangePop>);
    expect(screen.getByText('2')).toHaveClass('animate-rise');
  });
});
