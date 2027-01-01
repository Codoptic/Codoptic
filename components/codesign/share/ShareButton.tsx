'use client';

import { useEffect, useState } from 'react';
import { SharePanel } from './SharePanel';

/** Opens the Share panel over the editor. Escape or a press outside the panel closes it. */
export function ShareButton({ designId, boardId }: { designId: string; boardId?: string }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        title="Share a link to these boards"
        className="inline-flex h-11 items-center gap-2 rounded-lg px-3 text-sm text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:h-9"
      >
        Share
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <SharePanel designId={designId} boardId={boardId} onClose={() => setOpen(false)} />
        </div>
      )}
    </>
  );
}
