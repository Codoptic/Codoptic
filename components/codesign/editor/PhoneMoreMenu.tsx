'use client';

import { Code2, Download, MoreHorizontal, Share2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { shareDesign } from '../export/shareDesign';

const BUTTON = 'inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-ink-300 hover:bg-ink-800 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:hidden';

/**
 * The phone's More menu in the top bar: export, share and hand to Code. The desktop keeps these as buttons in the header.
 * Share uses the system share sheet when there is one; otherwise it opens the export menu, so nothing is sent without a choice.
 */
export function PhoneMoreMenu({ designId, title, onExport, onHandToCode }: { designId: string; title: string; onExport: () => void; onHandToCode: () => void }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);

  // Escape and a tap outside close the menu.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  const share = async () => {
    setOpen(false);
    setMessage('Getting the PDF ready to share…');
    const outcome = await shareDesign(designId, title);
    if (outcome.status === 'shared' || outcome.status === 'cancelled') setMessage(null);
    else if (outcome.status === 'unsupported') {
      setMessage(null);
      onExport();
    } else setMessage(outcome.message);
  };

  const item = 'flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-sm text-ink-100 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

  return (
    <div ref={root} className="relative md:hidden">
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={menuId} aria-label="More" onClick={() => setOpen((o) => !o)} className={BUTTON}>
        <MoreHorizontal size={18} strokeWidth={1.8} aria-hidden />
      </button>
      {open ? (
        <div id={menuId} role="menu" aria-label="More" className="absolute right-0 top-12 z-40 grid w-56 gap-1 rounded-lg border border-ink-700 bg-ink-900 p-1 shadow-xl">
          <button type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onExport(); }}>
            <Download size={16} strokeWidth={1.8} aria-hidden />Export
          </button>
          <button type="button" role="menuitem" className={item} onClick={() => void share()}>
            <Share2 size={16} strokeWidth={1.8} aria-hidden />Share
          </button>
          <button type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onHandToCode(); }}>
            <Code2 size={16} strokeWidth={1.8} aria-hidden />Hand to Code
          </button>
        </div>
      ) : null}
      {message ? <p role="status" className="absolute right-0 top-12 z-40 w-64 rounded-lg border border-ink-700 bg-ink-900 p-3 text-sm text-ink-200">{message}</p> : null}
    </div>
  );
}
