import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { ViewControls } from './ViewControls';

const mount = (patch: Partial<ComponentProps<typeof ViewControls>> = {}) => {
  const props: ComponentProps<typeof ViewControls> = {
    zoomPercent: 75,
    onZoomOut: vi.fn(),
    onZoomIn: vi.fn(),
    onFitWidth: vi.fn(),
    onFitPage: vi.fn(),
    panning: false,
    onPan: vi.fn(),
    recognitionShown: false,
    onRecognition: vi.fn(),
    ...patch,
  };
  render(<ViewControls {...props} />);
  return props;
};

const group = () => within(screen.getByRole('group', { name: 'Вид чертежа' }));

describe('ViewControls', () => {
  it('каждая кнопка зовёт своё действие, масштаб вида виден', () => {
    const props = mount();
    for (const [name, action] of [
      ['Уменьшить', props.onZoomOut],
      ['Увеличить', props.onZoomIn],
      ['По ширине', props.onFitWidth],
      ['Целиком', props.onFitPage],
      ['Панорама', props.onPan],
      ['Показать распознанные блоки', props.onRecognition],
    ] as const) {
      fireEvent.click(group().getByRole('button', { name }));
      expect(action).toHaveBeenCalledTimes(1);
    }
    expect(screen.getByText('75 %')).toBeInTheDocument();
  });

  it('включённые панорама и распознавание отмечены', () => {
    mount({ panning: true, recognitionShown: true });
    expect(group().getByRole('button', { name: 'Панорама' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(group().getByRole('button', { name: 'Скрыть распознанные блоки' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('дочерняя кнопка (калибровка масштаба) входит в ту же группу', () => {
    mount({ children: <button type="button">Масштаб</button> });
    expect(group().getByRole('button', { name: 'Масштаб' })).toBeInTheDocument();
  });
});
