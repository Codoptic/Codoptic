import { useState } from 'react';
import { UndoNotice } from './UndoNotice';
import type { CodeSpaceUndo } from '@/lib/code-space/core';

/**
 * The Undo for a change just made in Code Space (a memory saved or forgotten). It is fixed when first drawn, so a re-render
 * does not restart the ten seconds. The server checks again when pressed: a refused Undo says why, and a taken-back one says so.
 */
export function UndoLine({ undo, onUndo }: { undo: CodeSpaceUndo; onUndo: (token: string) => Promise<string | null> }) {
  const [expiresIn] = useState(() => Math.max(0, undo.expiresAt - Date.now()));
  const [why, setWhy] = useState<string | null>(null);
  const [undone, setUndone] = useState(false);
  if (undone) return <p role="status" className="px-1 py-1 font-normal text-ink-400">Undone: {undo.label}</p>;
  // Already past its time when first drawn: it is not offered at all, so it does not flash for a moment.
  if (expiresIn <= 0) return null;
  return (
    <div className="grid min-w-0 max-w-full gap-1 px-1 py-1 font-normal">
      <UndoNotice undo={{ token: undo.token, label: undo.label, expiresIn }} onUndo={(token) => void onUndo(token).then((failure) => (failure ? setWhy(failure) : setUndone(true)))} />
      {why ? <p role="alert" className="text-[13px] text-warn">{why}</p> : null}
    </div>
  );
}
