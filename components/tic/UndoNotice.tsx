'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';

/** What the server can still take back: the words of the change, and how long the person has to press Undo. */
export interface UndoOffer {
  token: string;
  label: string;
  expiresIn: number;
}

/**
 * A short line after a memory is saved, edited or forgotten, with Undo for about ten seconds. The server checks again when
 * Undo is pressed, so a memory changed since is left as it is and says so.
 */
export function UndoNotice({ undo, onUndo }: { undo: UndoOffer | null; onUndo: (token: string) => void }) {
  const [lapsed, setLapsed] = useState<string | null>(null);
  const token = undo?.token ?? null;
  const expiresIn = undo?.expiresIn ?? 0;

  useEffect(() => {
    if (token === null) return;
    // The view says how long is left when it was made, so the line goes at the same moment the server stops accepting it.
    const timer = window.setTimeout(() => setLapsed(token), Math.max(0, expiresIn));
    return () => window.clearTimeout(timer);
  }, [token, expiresIn]);

  if (!undo || lapsed === undo.token) return null;
  return (
    <div role="status" aria-live="polite" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-ink-600 bg-ink-900 px-4 py-2 text-[15px] leading-6 text-ink-100">
      <span className="min-w-0 flex-1 break-words">{undo.label}</span>
      <Button className="min-h-11" onClick={() => onUndo(undo.token)}>Undo</Button>
    </div>
  );
}
