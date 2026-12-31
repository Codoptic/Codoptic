'use client';

import { useEffect, useRef } from 'react';

/**
 * A notice at the foot of the editor goes by itself after a few seconds, so an old "Nothing to take back." does not stay
 * on screen. Each new notice starts its own wait; the clear function is read through a ref so a re-render never restarts it.
 */
export function useFadingNotice(notice: string | null, clear: () => void, ms = 4000) {
  const clearRef = useRef(clear);
  useEffect(() => {
    clearRef.current = clear;
  });
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => clearRef.current(), ms);
    return () => clearTimeout(t);
  }, [notice, ms]);
}
