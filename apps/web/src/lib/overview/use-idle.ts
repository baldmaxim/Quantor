'use client';

import { useEffect, useState } from 'react';

const WAIT_MS = 3_000;
const FALLBACK_MS = 600;

/** Основное содержимое уже показано и браузер свободен: можно грузить тяжёлое и необязательное. */
export const useIdle = (): boolean => {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const done = (): void => setIdle(true);
    // Safari до 26 версии requestIdleCallback не знает.
    if (typeof window.requestIdleCallback !== 'function') {
      const timer = window.setTimeout(done, FALLBACK_MS);
      return () => window.clearTimeout(timer);
    }
    const id = window.requestIdleCallback(done, { timeout: WAIT_MS });
    return () => window.cancelIdleCallback(id);
  }, []);
  return idle;
};
