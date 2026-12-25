'use client';

import { useState, type FC, type ReactNode } from 'react';

import { cx } from '@/components/ui';

interface IChangePopProps {
  /** По нему видно, что содержимое сменилось. */
  readonly value: string | number;
  readonly className?: string;
  readonly children: ReactNode;
}

/** Содержимое, которое сменилось на глазах, коротко всплывает. При первом показе стоит спокойно. */
export const ChangePop: FC<IChangePopProps> = ({ value, className, children }) => {
  const [seen, setSeen] = useState({ value, changed: false });
  if (seen.value !== value) setSeen({ value, changed: true });
  return (
    <span key={value} className={cx('inline-flex', seen.changed && 'animate-rise', className)}>
      {children}
    </span>
  );
};
