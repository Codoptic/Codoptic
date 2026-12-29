'use client';

import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { IconButton } from '@/components/ui';
import { DIVIDER_PX, clampRatio, fitsTwo, minRatio, ratioForKey, type SplitSlot, type SplitState } from './workspace/splitView';

export interface SplitConversationsProps {
  /** Null outside a split: the one conversation in `fallbackSessionId` fills the area. */
  split: SplitState | null;
  fallbackSessionId: string | null;
  /** The title of each conversation, for the pane strip and the narrow switch. */
  titles: Record<SplitSlot, string>;
  /** Renders the conversation panel for a slot. Each slot keeps its own mounted panel, so drafts and streams stay with it. */
  renderPane: (slot: SplitSlot, sessionId: string | null, active: boolean) => ReactNode;
  onActivate: (slot: SplitSlot) => void;
  onClose: (slot: SplitSlot) => void;
  onRatio: (ratio: number) => void;
  /** Tests can set the width; the app measures it. */
  containerWidth?: number;
}

const SLOT_LABEL: Record<SplitSlot, string> = { a: 'Left conversation', b: 'Right conversation' };

/**
 * Lays out one or two conversations. Two panes share the width with a divider. When the area is too narrow for two, only the
 * active one shows, with a switch above it. Every slot keeps its panel mounted, so drafts and streams stay with their conversation.
 * Keys are by slot, so going from one pane to two (or closing one) never remounts the other.
 */
export function SplitConversations({ split, fallbackSessionId, titles, renderPane, onActivate, onClose, onRatio, containerWidth }: SplitConversationsProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [measured, setMeasured] = useState(0);
  useLayoutEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const read = () => setMeasured(node.getBoundingClientRect().width);
    read();
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    watch?.observe(node);
    if (!watch) window.addEventListener('resize', read);
    return () => {
      watch?.disconnect();
      window.removeEventListener('resize', read);
    };
  }, []);

  const width = containerWidth ?? measured;
  const twoPanes = !!split && !!split.slots.a && !!split.slots.b;
  const fits = twoPanes && fitsTwo(width);
  const shownSlot: SplitSlot = !split ? 'a' : split.slots[split.active] ? split.active : split.slots.a ? 'a' : 'b';
  const ratio = clampRatio(split?.ratio ?? 0.5, width);
  const ratioNow = Math.round(ratio * 100);
  const minNow = Math.round(minRatio(width) * 100);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!split) return;
    const next = ratioForKey(split.ratio, event.key, width);
    if (next == null) return;
    event.preventDefault();
    onRatio(next);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    onRatio(clampRatio((event.clientX - rect.left) / Math.max(1, rect.width - DIVIDER_PX), width));
  };

  const pane = (slot: SplitSlot) => {
    const sessionId = split ? split.slots[slot] : fallbackSessionId;
    const active = !split || split.active === slot;
    const inactiveNarrow = twoPanes && !fits && !active;
    return (
      <section
        aria-label={SLOT_LABEL[slot]}
        data-slot={slot}
        data-active={twoPanes && active ? 'true' : undefined}
        onPointerDownCapture={twoPanes ? () => onActivate(slot) : undefined}
        onFocusCapture={twoPanes ? () => onActivate(slot) : undefined}
        className={`min-h-0 min-w-0 flex-col ${inactiveNarrow ? 'hidden' : 'flex'}`}
        style={fits ? { flex: `${slot === 'a' ? ratio : 1 - ratio} 1 0px` } : { flex: '1 1 0px' }}
      >
        {fits && (
          <div className={`flex h-8 shrink-0 items-center gap-2 border-b border-b-ink-700 px-3 text-[13px] ${active ? 'border-t-2 border-t-accent text-ink-100' : 'text-ink-400'}`}>
            <span className="min-w-0 flex-1 truncate" title={titles[slot]}>
              {titles[slot]}
            </span>
            {active && <span className="shrink-0 text-[12px] text-ink-400">Active</span>}
            <IconButton icon={X} label={`Close ${titles[slot]}`} size="sm" onClick={() => onClose(slot)} />
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{renderPane(slot, sessionId, active)}</div>
      </section>
    );
  };

  return (
    <div ref={rootRef} data-testid="split-conversations" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {twoPanes && !fits && (
        <div role="group" aria-label="Switch conversation" className="flex h-9 shrink-0 items-center gap-1 border-b border-ink-700 px-2">
          {(['a', 'b'] as const).map((slot) => (
            <div key={slot} className={`flex min-w-0 flex-1 items-center rounded-md ${split!.active === slot ? 'bg-ink-700/70' : ''}`}>
            <button
              type="button"
              aria-pressed={split!.active === slot}
              onClick={() => onActivate(slot)}
              className={`ui-row min-h-8 min-w-0 flex-1 truncate rounded-md px-2 text-left text-[13px] ${split!.active === slot ? 'text-ink-100' : 'text-ink-400 hover:text-ink-100'}`}
            >
              {titles[slot]}
            </button>
            <IconButton icon={X} label={`Close ${titles[slot]}`} size="sm" onClick={() => onClose(slot)} />
            </div>
          ))}
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1">
        {twoPanes ? (
          <>
            <Fragment key="slot-a">{pane('a')}</Fragment>
            <div
              key="divider"
              role="separator"
              tabIndex={fits ? 0 : -1}
              aria-orientation="vertical"
              aria-label="Width of the two conversations"
              aria-valuemin={minNow}
              aria-valuemax={100 - minNow}
              aria-valuenow={ratioNow}
              aria-valuetext={`Left conversation ${ratioNow} percent`}
              hidden={!fits}
              onKeyDown={onKey}
              onDoubleClick={() => onRatio(0.5)}
              onPointerDown={(event) => {
                dragging.current = true;
                event.currentTarget.setPointerCapture?.(event.pointerId);
              }}
              onPointerMove={onPointerMove}
              onPointerUp={() => {
                dragging.current = false;
              }}
              title="Drag, or use the arrow keys. Double-click to make them even."
              className="group relative w-2 shrink-0 cursor-col-resize touch-none focus-visible:outline-none"
            >
              <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-ink-700 group-focus-visible:w-0.5 group-focus-visible:bg-accent" />
            </div>
            <Fragment key="slot-b">{pane('b')}</Fragment>
          </>
        ) : (
          <Fragment key={`slot-${shownSlot}`}>{pane(shownSlot)}</Fragment>
        )}
      </div>
    </div>
  );
}
