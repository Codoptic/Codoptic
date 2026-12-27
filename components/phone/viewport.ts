'use client';

import { useEffect, useState } from 'react';

/**
 * The part of the screen not covered by the on-screen keyboard. On an iPhone the page does not always shrink when the
 * keyboard opens, so the message box would sit under it. Null until measured, and when the browser has no visualViewport.
 */
export function useVisibleView(): { height: number; top: number } | null {
  const [view, setView] = useState<{ height: number; top: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const read = () => setView({ height: Math.round(vv.height), top: Math.round(vv.offsetTop) });
    read();
    vv.addEventListener('resize', read);
    vv.addEventListener('scroll', read);
    return () => {
      vv.removeEventListener('resize', read);
      vv.removeEventListener('scroll', read);
    };
  }, []);
  return view;
}

/** Inline style for the app's full-height root: the visible part of the screen, so the footer stays above the keyboard. */
export const visibleStyle = (view: { height: number; top: number } | null): React.CSSProperties | undefined =>
  view ? { height: view.height, transform: view.top ? `translateY(${view.top}px)` : undefined } : undefined;
