'use client';

import { usePathname } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { AlertListener } from '@/components/alerts/AlertListener';
import { ShareWithPhone } from '@/components/diagram/ShareWithPhone';
import { CommandPaletteProvider } from '@/components/command-palette/CommandPaletteProvider';
import { DesignPaletteSource } from '@/components/codesign/home/DesignPaletteSource';
import { useDiagramStore } from '@/lib/state/store';
import { readUiPreference } from '@/lib/state/uiPreferences';
import { firstProvider } from './firstProvider';

/** What surrounds every page on the Mac. The phone page has its own alerts and no way to these addresses. */
export function AppChrome({ children }: { children: ReactNode }) {
  // The model chosen in the app is the same on every page, however the page was opened.
  useEffect(() => useDiagramStore.getState().hydrateProvider(), []);
  const onPhone = usePathname() === '/phone';
  useEffect(() => {
    if (onPhone || readUiPreference('provider')) return;
    let gone = false;
    fetch('/api/health/providers')
      .then((answer) => (answer.ok ? answer.json() : null))
      .then((answer) => { const first = firstProvider(answer); if (first && !gone) useDiagramStore.getState().startWithProvider(first); }, () => undefined);
    return () => { gone = true; };
  }, [onPhone]);
  if (onPhone) return children;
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
