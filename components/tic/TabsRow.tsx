'use client';

import type { ReactNode } from 'react';

/**
 * The row of places in the Tic panel. On a phone the row scrolls sideways, so a soft edge at the right shows that more tabs
 * follow. The edge is hidden once the row is wide enough to show them all.
 */
export function TabsRow({ children }: { children: ReactNode }) {
  return (
    <div className="relative" data-tabs-row>
      {children}
      <span aria-hidden data-more-tabs className="pointer-events-none absolute inset-y-0 right-0 w-10 rounded-r-lg bg-gradient-to-l from-ink-900 to-transparent sm:hidden" />
    </div>
  );
}
