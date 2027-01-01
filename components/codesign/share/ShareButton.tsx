'use client';

import { useEffect, useState } from 'react';
import { SharePanel } from './SharePanel';

/** The Share panel over the page, closed by Escape or a press outside it. Opened by the editor's Share button. */
export function ShareDialog({ designId, boardId, onClose, onSendToChat }: { designId: string; boardId?: string; onClose: () => void; onSendToChat?: (text: string) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <SharePanel designId={designId} boardId={boardId} onClose={onClose} onSendToChat={onSendToChat} />
    </div>
  );
}

/** Opens the Share panel from a button of its own. The editor uses ShareDialog with its own button instead. */
export function ShareButton({ designId, boardId }: { designId: string; boardId?: string }) {
  const [open, setOpen] = useState(false);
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
      {open && <ShareDialog designId={designId} boardId={boardId} onClose={() => setOpen(false)} />}
    </>
  );
}
