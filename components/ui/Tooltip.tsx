'use client';

import { shortcutText } from '@/lib/util/shortcut';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { placeBeside, type Place, type Side } from './floating';

const HOVER_MS = 350;
const HOLD_MS = 450;

/**
 * A short label for a control: on hover, on keyboard focus, and on press-and-hold where there is no pointer to hover with.
 * It repeats the control's name for people who see it; screen readers already have the name from the control itself.
 */
export function Tooltip({ text, shortcut, side = 'top', children, className = '' }: { text: string; shortcut?: string; side?: Side; children: ReactNode; className?: string }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);

  const show = useCallback((after: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(true), after);
  }, []);
  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(false);
    setPlace(null);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    if (!open || !anchor.current || !bubble.current) return;
    const box = bubble.current.getBoundingClientRect();
    setPlace(placeBeside(anchor.current.getBoundingClientRect(), box, { width: window.innerWidth, height: window.innerHeight }, side));
  }, [open, side, text]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', hide, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', hide, true);
    };
  }, [open, hide]);

  return (
    <span
      ref={anchor}
      className={`inline-flex ${className}`}
      onPointerEnter={(event) => event.pointerType === 'mouse' && show(HOVER_MS)}
      onPointerLeave={hide}
      onPointerDown={(event) => (event.pointerType === 'mouse' ? hide() : show(HOLD_MS))}
      onPointerUp={(event) => event.pointerType !== 'mouse' && window.clearTimeout(timer.current)}
      onFocus={(event) => event.target.matches(':focus-visible') && show(0)}
      onBlur={hide}
    >
      {children}
      {open &&
        createPortal(
          <span
            ref={bubble}
            id={id}
            role="tooltip"
            style={{ left: place?.left ?? 0, top: place?.top ?? 0, visibility: place ? 'visible' : 'hidden' }}
            className="pointer-events-none fixed z-[90] flex max-w-[min(280px,calc(100vw-16px))] items-center gap-2 rounded-md border border-ink-700 bg-ink-800 px-2 py-1 text-[13px] leading-[18px] text-ink-100 shadow-lg"
          >
            {text}
            {shortcut && <kbd className="shrink-0 rounded border border-ink-600 px-1 font-sans text-[13px] leading-4 text-ink-400">{shortcutText(shortcut)}</kbd>}
          </span>,
          document.body,
        )}
    </span>
  );
}
