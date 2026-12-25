'use client';

import { Check, type LucideIcon } from 'lucide-react';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import type { Tone } from './Button';
import { placeBeside, type Place, type Side } from './floating';

export interface MenuItem {
  id: string;
  label: string;
  /** One line under the label, for a choice that needs explaining. */
  hint?: string;
  icon?: LucideIcon;
  tone?: Tone;
  /** Set on every item of a pick-one list. */
  checked?: boolean;
  disabled?: boolean;
  /** Draws a rule above. */
  separated?: boolean;
  onSelect: () => void;
}

const TEXT: Record<Tone, string> = { plain: 'text-ink-300', go: 'text-accent', good: 'text-accent-cool', change: 'text-accent-warm', warn: 'text-warn', stop: 'text-danger' };

export interface MenuTriggerProps {
  ref: Ref<HTMLButtonElement>;
  'aria-haspopup': 'menu';
  'aria-expanded': boolean;
  'aria-controls': string | undefined;
  onClick: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

/** A list of actions or a pick-one list, opened from any button. Arrows move, letters jump, Escape closes and gives focus back. */
export function Menu({ label, items, trigger, side = 'bottom', align = 'end', width = 240 }: { label: string; items: MenuItem[]; trigger: (props: MenuTriggerProps) => ReactNode; side?: Side; align?: 'start' | 'center' | 'end'; width?: number }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = useCallback((refocus = true) => {
    setOpen(false);
    setPlace(null);
    if (refocus) button.current?.focus();
  }, []);

  const choices = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);

  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) return;
    setPlace(placeBeside(button.current.getBoundingClientRect(), list.current.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, side, align));
  }, [open, side, align, items.length]);

  const placed = place !== null;
  useEffect(() => {
    if (!open || !placed) return;
    (list.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? choices()[0])?.focus();
  }, [open, placed]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!button.current?.contains(target) && !list.current?.contains(target)) close(false);
    };
    const onResize = () => close(false);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('resize', onResize);
    };
  }, [open, close]);

  const onListKey = (event: KeyboardEvent) => {
    const all = choices();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const go = (index: number) => {
      event.preventDefault();
      all[(index + all.length) % all.length]?.focus();
    };
    if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(at - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(all.length - 1);
    else if (event.key === 'Tab') close(false);
    else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
      const next = [...all.slice(at + 1), ...all.slice(0, at + 1)].find((item) => item.dataset.label?.startsWith(event.key.toLowerCase()));
      next?.focus();
    }
  };

  const pickOne = items.some((item) => item.checked !== undefined);
  return (
    <>
      {trigger({
        ref: button,
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        'aria-controls': open ? id : undefined,
        onClick: () => (open ? close() : setOpen(true)),
        onKeyDown: (event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          setOpen(true);
        },
      })}
      {open &&
        createPortal(
          <div
            ref={list}
            id={id}
            role="menu"
            aria-label={label}
            onKeyDown={onListKey}
            style={{ left: place?.left ?? 0, top: place?.top ?? 0, width: `min(${width}px, calc(100vw - 16px))`, visibility: place ? 'visible' : 'hidden' }}
            className="fixed z-[80] max-h-[min(420px,calc(100dvh-16px))] overflow-y-auto rounded-lg border border-ink-700 bg-ink-900 p-1 text-sm text-ink-200 shadow-xl"
          >
            {items.map((item) => (
              <Fragment key={item.id}>
                {item.separated && <div role="separator" className="my-1 h-px bg-ink-700" />}
                <button
                  type="button"
                  role={pickOne ? 'menuitemradio' : 'menuitem'}
                  aria-checked={pickOne ? Boolean(item.checked) : undefined}
                  tabIndex={-1}
                  data-label={item.label.toLowerCase()}
                  disabled={item.disabled}
                  onClick={() => {
                    close();
                    item.onSelect();
                  }}
                  className={`ui-row flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left hover:bg-ink-800 focus:bg-ink-800 focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 ${item.checked ? 'bg-accent/10' : ''}`}
                >
                  {item.icon && <item.icon size={16} strokeWidth={1.9} aria-hidden className={`mt-0.5 shrink-0 ${TEXT[item.tone ?? 'plain']}`} />}
                  <span className="min-w-0 flex-1">
                    <span className={`block leading-5 ${item.tone === 'stop' ? 'text-danger' : 'text-ink-100'}`}>{item.label}</span>
                    {item.hint && <span className="block text-[13px] leading-[18px] text-ink-400">{item.hint}</span>}
                  </span>
                  {pickOne && <Check size={16} aria-hidden className={`mt-0.5 shrink-0 text-accent ${item.checked ? '' : 'invisible'}`} />}
                </button>
              </Fragment>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
