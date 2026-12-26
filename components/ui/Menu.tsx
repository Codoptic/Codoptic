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

interface MenuProps {
  label: string;
  items: MenuItem[];
  trigger: (props: MenuTriggerProps) => ReactNode;
  side?: Side;
  align?: 'start' | 'center' | 'end';
  width?: number;
  /** Puts a box on top that narrows the list; this is its label. */
  search?: string;
  /** One more item made from the typed words, such as creating what was not found. */
  offer?: (typed: string) => MenuItem | null;
  /** One line above the list. */
  note?: string;
  onOpen?: () => void;
}

/** A list of actions or a pick-one list, opened from any button. Arrows move, letters jump, Escape closes and gives focus back. */
export function Menu({ label, items, trigger, side = 'bottom', align = 'end', width = 240, search, offer, note, onOpen }: MenuProps) {
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  const words = typed.trim();
  const shown = words ? items.filter((item) => item.label.toLowerCase().includes(words.toLowerCase())) : [...items];
  const extra = words ? offer?.(words) : null;
  if (extra) shown.push({ ...extra, separated: shown.length > 0 });
  // Its size follows what it lists, so it is placed again whenever that changes.
  const look = shown.map((item) => item.id).join('\n') + (note ?? '');

  const close = useCallback((refocus = true) => {
    setOpen(false);
    setPlace(null);
    setTyped('');
    if (refocus) button.current?.focus();
  }, []);

  const choices = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);

  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) return;
    setPlace(placeBeside(button.current.getBoundingClientRect(), list.current.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, side, align));
  }, [open, side, align, look]);

  const show = () => {
    setOpen(true);
    onOpen?.();
  };

  const placed = place !== null;
  useEffect(() => {
    if (!open || !placed) return;
    (list.current?.querySelector<HTMLElement>('input') ?? list.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? choices()[0])?.focus();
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
    const typing = event.target instanceof HTMLInputElement;
    const go = (index: number) => {
      event.preventDefault();
      all[(index + all.length) % all.length]?.focus();
    };
    if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(typing ? -1 : at - 1);
    else if (typing && event.key === 'Enter') {
      event.preventDefault();
      all[0]?.click();
    } else if (typing && event.key !== 'Tab' && event.key !== 'Escape') return;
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
        onClick: () => (open ? close() : show()),
        onKeyDown: (event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          show();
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
            {search && (
              <input
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                aria-label={search}
                placeholder={search}
                spellCheck={false}
                autoComplete="off"
                className="ui-row sticky top-0 z-10 mb-1 h-9 w-full rounded-md border border-ink-700 bg-ink-950 px-2.5 text-[13px] text-ink-100 placeholder:text-ink-500"
              />
            )}
            {note && <p className="px-2 pb-1.5 pt-1 text-[13px] leading-[18px] text-ink-400">{note}</p>}
            {shown.length === 0 && <p className="px-2 py-2 text-[13px] text-ink-400">Nothing matches “{words}”.</p>}
            {shown.map((item) => (
              <Fragment key={item.id}>
                {item.separated && <div role="separator" className="my-1 h-px bg-ink-700" />}
                <button
                  type="button"
                  role={item.checked !== undefined ? 'menuitemradio' : 'menuitem'}
                  aria-checked={item.checked}
                  tabIndex={-1}
                  data-label={item.label.toLowerCase()}
                  disabled={item.disabled}
                  onClick={() => {
                    close();
                    item.onSelect();
                  }}
                  className={`ui-row flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left hover:bg-ink-800 focus:bg-ink-800 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40 ${item.checked ? 'bg-accent/10' : ''}`}
                >
                  {item.icon && <item.icon size={16} strokeWidth={1.9} aria-hidden className={`mt-0.5 shrink-0 ${TEXT[item.tone ?? 'plain']}`} />}
                  <span className="min-w-0 flex-1">
                    <span className={`block break-words leading-5 ${item.tone === 'stop' ? 'text-danger' : 'text-ink-100'}`}>{item.label}</span>
                    {item.hint && <span className="block break-words text-[13px] leading-[18px] text-ink-400">{item.hint}</span>}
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
