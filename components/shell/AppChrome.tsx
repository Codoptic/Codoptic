'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { AlertListener } from '@/components/alerts/AlertListener';
import { ShareWithPhone } from '@/components/diagram/ShareWithPhone';
import { CommandPaletteProvider } from '@/components/command-palette/CommandPaletteProvider';
import { DesignPaletteSource } from '@/components/codesign/home/DesignPaletteSource';

/** What surrounds every page on the Mac. The phone page has its own alerts and no way to these addresses. */
export function AppChrome({ children }: { children: ReactNode }) {
  if (usePathname() === '/phone') return children;
  return (
    <>
      <CommandPaletteProvider>
        <DesignPaletteSource />
        {children}
      </CommandPaletteProvider>
      <AlertListener />
      <ShareWithPhone />
    </>
  );
}
