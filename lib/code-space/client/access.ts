'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';

export interface Access { full: boolean; possible: boolean; changedAt: number }

/** What the server said last. One copy for the page: the picker shows it, and a new run is asked for with it. */
let known: Access | null = null;
const listeners = new Set<() => void>();
const keep = (next: Access) => {
  known = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const isFullAccessOn = (): boolean => known?.full === true;

const ask = async (init?: RequestInit): Promise<boolean> => {
  const answer = await fetch('/api/code-space/access', init).catch(() => null);
  if (!answer?.ok) return false;
  keep((await answer.json()) as Access);
  return true;
};

export function useAccess() {
  const access = useSyncExternalStore(subscribe, () => known, () => null);
  useEffect(() => {
    void ask();
    // It may have been turned on from the phone meanwhile.
    const again = () => document.visibilityState === 'visible' && void ask();
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  }, []);
  const change = useCallback((full: boolean) => ask({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ full }) }), []);
  return { access, change };
}
