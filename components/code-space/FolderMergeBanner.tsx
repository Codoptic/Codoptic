'use client';

import { GitMerge } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConflictScreen } from './ConflictScreen';

/**
 * Shown when the project's own folder has a merge, rebase or pull unfinished in it (for example a pull that conflicted). It
 * opens the conflict screen on that folder. Nothing is shown when no operation is open, so a clean project looks as before.
 */
export function FolderMergeBanner({ projectRoot, running = false, onSettled }: { projectRoot: string; running?: boolean; onSettled?: () => void }) {
  const [open, setOpen] = useState<'merge' | 'rebase' | null>(null);
  const [screen, setScreen] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const look = () => {
      fetch('/api/code-space/merge-conflicts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectRoot, target: { kind: 'folder' }, request: { action: 'state' } }) })
        .then((answer) => answer.json())
        .then((reply: { ok?: boolean; operation?: 'merge' | 'rebase' | null }) => {
          if (live) setOpen(reply.ok ? reply.operation ?? null : null);
        })
        .catch(() => {
          if (live) setOpen(null);
        });
    };
    look();
    // Read again when a run ends (its pull may have conflicted) and when the window comes back, so a merge finished elsewhere goes away.
    document.addEventListener('visibilitychange', look);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', look);
    };
  }, [projectRoot, running]);

  if (!open && !said) return null;
  return (
    <div role="note" className={`min-w-0 rounded-lg border ${open ? 'border-warn/60' : 'border-ink-700'} bg-ink-900 px-3 py-2.5 text-[13px] leading-5 text-ink-200`}>
      {open && (
        <p className="flex min-w-0 flex-wrap items-center gap-2">
          <GitMerge size={16} aria-hidden className="shrink-0 text-warn" />
          <span>A {open} is unfinished in your project folder.</span>
          <button type="button" onClick={() => setScreen(true)} className="ui-row inline-flex min-h-9 items-center rounded-lg border border-ink-600 px-3 font-medium text-ink-100 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">Open the conflict screen</button>
        </p>
      )}
      {said && <p role="status" className={open ? 'mt-1 text-ink-300' : 'text-ink-300'}>{said}</p>}
      {screen && open && (
        <ConflictScreen
          projectRoot={projectRoot}
          target={{ kind: 'folder' }}
          title={`Conflicts in your project folder (${open})`}
          onClose={() => setScreen(false)}
          onMerged={(note) => {
            setScreen(false);
            setOpen(null);
            setSaid(note);
            onSettled?.();
          }}
        />
      )}
    </div>
  );
}
