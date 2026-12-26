'use client';

import { Switch } from '@/components/ui';
import { useDiagramStore } from '@/lib/state/store';

export function QuickModeToggle() {
  const quickMode = useDiagramStore((s) => s.quickMode);
  const setQuickMode = useDiagramStore((s) => s.setQuickMode);
  return (
    <Switch
      label="Quick mode"
      hint="Faster, less detail. Reads folders, imports and routes, not each file."
      checked={quickMode}
      onChange={setQuickMode}
    />
  );
}
