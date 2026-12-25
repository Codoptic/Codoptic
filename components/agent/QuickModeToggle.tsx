'use client';

import { Switch } from '@/components/ui';
import { useDiagramStore } from '@/lib/state/store';

export function QuickModeToggle() {
  const quickMode = useDiagramStore((s) => s.quickMode);
  const setQuickMode = useDiagramStore((s) => s.setQuickMode);
  return (
    <Switch
      label="Quick mode"
      hint={quickMode ? 'Draws from folders, imports and routes only. Faster, with less detail.' : 'Faster, with less detail: draws from folders, imports and routes without reading each file.'}
      checked={quickMode}
      onChange={setQuickMode}
    />
  );
}
