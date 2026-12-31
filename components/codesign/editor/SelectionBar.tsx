'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter, ArrowDown, ArrowUp, Copy, Group, Lock, Pencil, Trash2, Ungroup, Unlock } from 'lucide-react';
import { IconButton } from '@/components/ui/Button';
import type { Rect } from '../canvas/resize';
import { barSpot, type BarSlot } from './barLayout';

const LABEL: Record<Exclude<BarSlot, 'divider' | 'lock'>, string> = {
  rename: 'Rename the board',
  'align-left': 'Align left edges',
  'align-centre-x': 'Align centres across',
  'align-right': 'Align right edges',
  'align-top': 'Align tops',
  'align-centre-y': 'Align middles',
  'align-bottom': 'Align bottoms',
  'distribute-x': 'Space evenly across',
  'distribute-y': 'Space evenly down',
  group: 'Group',
  ungroup: 'Ungroup',
  forward: 'Bring forward',
  back: 'Send back',
  duplicate: 'Duplicate',
  delete: 'Delete',
};

const ICON: Record<Exclude<BarSlot, 'divider' | 'lock'>, LucideIcon> = {
  rename: Pencil,
  'align-left': AlignStartVertical,
  'align-centre-x': AlignCenterVertical,
  'align-right': AlignEndVertical,
  'align-top': AlignStartHorizontal,
  'align-centre-y': AlignCenterHorizontal,
  'align-bottom': AlignEndHorizontal,
  'distribute-x': AlignHorizontalDistributeCenter,
  'distribute-y': AlignVerticalDistributeCenter,
  group: Group,
  ungroup: Ungroup,
  forward: ArrowUp,
  back: ArrowDown,
  duplicate: Copy,
  delete: Trash2,
};

const SHORTCUT: Partial<Record<BarSlot, string>> = { rename: 'Enter', group: '⌘G', ungroup: '⇧⌘G', forward: '⌘]', back: '⌘[', duplicate: '⌘D', delete: 'Delete' };

/**
 * The floating bar over the selection: above it or below it, whichever covers nothing else, and never past the window's edges.
 * It is not part of the layout, so showing it never moves a board. Its own pointer presses never reach the canvas.
 */
export function SelectionBar({ anchor, room, others, bars, slots, lockedAll, away, onRun, rename }: { anchor: Rect | null; room: { w: number; h: number }; others: Rect[]; bars?: Rect[]; slots: BarSlot[]; lockedAll: boolean; away: boolean; onRun: (slot: BarSlot) => void; rename?: { value: string; onCommit: (name: string) => void; onCancel: () => void } }) {
  const ref = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useState({ w: 0, h: 0 });
  // The bar is measured again when its buttons change; it is set only when its size really changed, so this cannot loop.
  const shape = `${slots.join(',')}|${lockedAll}|${away}`;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width !== own.w || r.height !== own.h) setOwn({ w: r.width, h: r.height });
  }, [shape, own.w, own.h]);
  if (!anchor || (!slots.length && !rename)) return null;
  const at = barSpot(anchor, own, room, others, bars);
  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label="Selection"
      data-selection-bar
      onPointerDown={(e) => e.stopPropagation()}
      className={`absolute z-30 items-center gap-0.5 rounded-md border border-ink-800 bg-ink-900 p-1 shadow-lg ${away ? 'hidden md:flex' : 'flex'}`}
      style={{ left: at.left, top: at.top, visibility: own.w ? 'visible' : 'hidden' }}
    >
      {rename ? (
        <input
          aria-label="Board name"
          autoFocus
          defaultValue={rename.value}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') rename.onCommit(e.currentTarget.value);
            if (e.key === 'Escape') rename.onCancel();
          }}
          onBlur={() => rename.onCancel()}
          className="h-8 w-56 rounded-md border border-ink-700 bg-ink-950 px-2 text-sm text-ink-100 outline-none focus:border-accent"
        />
      ) : null}
      {rename ? null : slots.map((slot, i) => {
        if (slot === 'divider') return <span key={`div-${i}`} aria-hidden className="mx-1 h-5 w-px bg-ink-800" />;
        const label = slot === 'lock' ? (lockedAll ? 'Unlock' : 'Lock') : LABEL[slot];
        const Icon = slot === 'lock' ? (lockedAll ? Unlock : Lock) : ICON[slot];
        const shortcut = slot === 'lock' ? '⇧⌘L' : SHORTCUT[slot];
        return <IconButton key={slot} size="sm" icon={Icon} label={label} shortcut={shortcut} onClick={() => onRun(slot)} />;
      })}
    </div>
  );
}
