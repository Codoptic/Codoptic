'use client';

import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { usePaletteOpener } from './CommandPaletteProvider';

/**
 * The strip across the top of the workbench. Its button opens the command palette and shows the key that does the same,
 * so the shortcut is visible rather than hidden.
 */
export function CommandBar() {
  const open = usePaletteOpener();
  // Read the platform after mount so the server and first render agree.
  const [keyLabel, setKeyLabel] = useState('Ctrl+K');
  useEffect(() => {
    if (/Mac|iPhone|iPad|iPod/.test(navigator.platform)) setKeyLabel('⌘K');
  }, []);

  return (
    <div className="flex h-10 shrink-0 items-center justify-end border-b border-ink-700 bg-ink-900 px-3">
      <button
        type="button"
        onClick={() => open?.()}
        disabled={!open}
        aria-keyshortcuts="Control+K Meta+K"
        title="Search actions, pages, files and conversations"
        className="inline-flex h-7 items-center gap-2 rounded-md border border-ink-700 bg-ink-850 px-2.5 text-[13px] text-ink-300 hover:border-accent/45 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40"
      >
        <Search size={13} aria-hidden="true" />
        <span>Actions</span>
        <kbd className="rounded border border-ink-700 px-1 font-mono text-[11px] text-ink-400">{keyLabel}</kbd>
      </button>
    </div>
  );
}
