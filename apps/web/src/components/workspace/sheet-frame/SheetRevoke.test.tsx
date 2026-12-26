import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';

import { SheetRevoke } from './SheetRevoke';

vi.mock('@/components/cad/mep/CadMepRevoke', () => ({
  CadMepRevoke: ({ decision, label }: { decision: { id: string }; label: string }) => (
    <button type="button">{`${label}: ${decision.id}`}</button>
  ),
}));

type Props = ComponentProps<typeof SheetRevoke>;
const mount = (mask: object | null, mep: object | null) =>
  render(<SheetRevoke mask={mask as Props['mask']} mep={mep as Props['mep']} />);
const button = () => screen.getByRole('button', { name: /^Вернуть на проверку/ });

it('лист КР возвращается на проверку; пока сохраняется - нельзя', () => {
  const onSetStatus = vi.fn();
  const { unmount } = mount({ updating: false, onSetStatus }, null);
  fireEvent.click(button());
  expect(onSetStatus).toHaveBeenCalledExactlyOnceWith('needs_review');
  unmount();

  mount({ updating: true, onSetStatus }, null);
  expect(button()).toBeDisabled();
});

it('лист АР отзывает свою приёмку; при принятых трассах - нельзя, причина в подсказке', () => {
  const approval = { id: 'a1' };
  const { unmount } = mount(null, { approval, routeJobs: [], parent: {} });
  expect(button()).toHaveTextContent('a1');
  unmount();

  mount(null, { approval, routeJobs: [{ accepted: true, approval_id: 'a1' }], parent: {} });
  expect(button()).toBeDisabled();
  expect(button()).toHaveAttribute('title', expect.stringMatching(/трасс/));
});

it('записи о приёмке нет - кнопки нет', () => {
  const { container } = mount(null, { approval: null, routeJobs: [], parent: {} });
  expect(container).toBeEmptyDOMElement();
});
