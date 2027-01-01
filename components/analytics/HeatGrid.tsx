'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IconButton } from '@/components/ui';
import type { UsageDay } from '@/lib/analytics/types';
import { estimateOf } from './figures';
import { formatInt, formatShort, gridLayout, type GridCell } from './grid';
import { heatCuts, heatLevel, type HeatLevel } from './heat';

/**
 * A contribution calendar: a column per week, a row per weekday, one square a day. The colour is the day's quartile of use; a day
 * with no use is a quiet grey square. Each square is a button with its date and figure in its name. Arrow keys move (down and up
 * by a day, left and right by a week), Home and End go to the ends. The card above a square and the readout under the title show
 * the day under the pointer or with focus.
 */

/** Squares grow with the room there is, between the sizes `.heat-grid` sets in globals.css. Narrower than that, the weeks scroll. */
const GAP = 3;
const HEAD = 16;
const LABELS = 30;
const LEVEL_CLASS: Record<HeatLevel, string> = {
  0: 'bg-[rgb(var(--heat-0))]',
  1: 'bg-[rgb(var(--heat-1))]',
  2: 'bg-[rgb(var(--heat-2))]',
  3: 'bg-[rgb(var(--heat-3))]',
  4: 'bg-[rgb(var(--heat-4))]',
};
/** A hairline inside each square keeps its edge on both themes without changing its size. */
const EDGE = 'shadow-[inset_0_0_0_1px_rgb(var(--ink-100)/0.07)]';
const DAY_WORDS = new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const MONTH = new Intl.DateTimeFormat('en-AU', { month: 'short', timeZone: 'UTC' });
const WEEKDAY_ROWS: Array<[number, string]> = [
  [1, 'Mon'],
  [3, 'Wed'],
  [5, 'Fri'],
];
const STEP: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, ArrowRight: 7, ArrowLeft: -7 };

const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const dayOfMonth = (day: string) => Number(day.slice(8, 10));
/** A day's tokens in words, saying how much of them was counted from text. */
const figureOf = (d: UsageDay) => {
  const estimate = estimateOf([d]);
  return d.tokens > 0 ? `${formatInt(d.tokens)} tokens${estimate ? `, ${estimate}` : ''}` : 'No use';
};

/** A month name above the week that holds its first day. A partial first month is dropped when the next month starts close to it. */
function monthMarks(days: UsageDay[], cells: GridCell[]): Array<{ col: number; label: string }> {
  const marks = days.flatMap((d, i) => (dayOfMonth(d.day) === 1 || i === 0 ? [{ col: cells[i]!.col, label: MONTH.format(utc(d.day)) }] : []));
  const next = marks[1];
  const partialStart = days.length > 0 && dayOfMonth(days[0]!.day) !== 1 && next !== undefined && next.col - (marks[0]?.col ?? 0) < 3;
  return partialStart ? marks.slice(1) : marks;
}

export function HeatGrid({ days, selected, onSelect }: { days: UsageDay[]; selected: string | null; onSelect: (day: string) => void }) {
  const layout = useMemo(() => gridLayout(days), [days]);
  const cuts = useMemo(() => heatCuts(days.map((d) => d.tokens)), [days]);
  const marks = useMemo(() => monthMarks(days, layout.cells), [days, layout.cells]);
  const total = useMemo(() => days.reduce((sum, d) => sum + d.tokens, 0), [days]);
  const activeDays = useMemo(() => days.filter((d) => d.tokens > 0).length, [days]);
  const totalEstimate = useMemo(() => estimateOf(days), [days]);
  const selectedIndex = selected ? days.findIndex((d) => d.day === selected) : -1;
  // Where the keyboard starts: the chosen day, else the latest day with use, else the latest day.
  const startIndex = useMemo(() => {
    if (selectedIndex >= 0) return selectedIndex;
    for (let i = days.length - 1; i >= 0; i--) if (days[i]!.tokens > 0) return i;
    return Math.max(0, days.length - 1);
  }, [days, selectedIndex]);
  const [focus, setFocus] = useState<number | null>(null);
  const [tip, setTip] = useState<{ index: number; x: number; y: number } | null>(null);
  const active = Math.min(Math.max(0, focus ?? startIndex), Math.max(0, days.length - 1));
  const cells = useRef<Array<HTMLButtonElement | null>>([]);
  const box = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  /** Escape closed the card: a scroll does not bring it back. */
  const dismissed = useRef(false);
  /** The newest weeks are in view, and stay there as the room changes. `end` is the furthest scroll at the last measure. */
  const pinned = useRef(true);
  const end = useRef(0);

  // A day chosen elsewhere (the model chart) takes the readout and the tab stop with it.
  const [seen, setSeen] = useState(selected);
  if (selected !== seen) {
    setSeen(selected);
    if (selectedIndex >= 0) setFocus(selectedIndex);
  }

  // The most recent weeks are the ones in view; older weeks scroll in from the left on a narrow screen.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollLeft = el.scrollWidth;
    end.current = el.scrollWidth - el.clientWidth;
    pinned.current = true;
  }, [days]);

  // A narrower window would otherwise leave older weeks showing. Someone who scrolled back to them stays there.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => {
      if (pinned.current) el.scrollLeft = el.scrollWidth;
      end.current = el.scrollWidth - el.clientWidth;
    });
    watch.observe(el);
    if (el.firstElementChild) watch.observe(el.firstElementChild);
    return () => watch.disconnect();
  }, []);

  /** The card sits over its square. */
  const showTip = (index: number) => {
    const cell = cells.current[index];
    const frame = box.current;
    if (!cell || !frame) return;
    const at = cell.getBoundingClientRect();
    const around = frame.getBoundingClientRect();
    dismissed.current = false;
    setTip({ index, x: at.left - around.left + at.width / 2, y: at.top - around.top });
  };

  // The card's width depends on its words, so it is measured once drawn and then kept inside the calendar.
  useLayoutEffect(() => {
    if (!tip || !card.current || !box.current) return;
    const half = card.current.offsetWidth / 2;
    const width = box.current.getBoundingClientRect().width;
    card.current.style.left = `${Math.min(Math.max(tip.x, half), Math.max(half, width - half))}px`;
  }, [tip]);

  // Escape closes the card however it was opened, a resting mouse included (WCAG 1.4.13).
  const open = tip !== null;
  useEffect(() => {
    if (!open) return;
    const close = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      dismissed.current = true;
      setTip(null);
    };
    document.addEventListener('keydown', close, true);
    return () => document.removeEventListener('keydown', close, true);
  }, [open]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    pinned.current = el.scrollLeft >= Math.min(end.current, el.scrollWidth - el.clientWidth) - 2;
    // The keyboard moves focus and the weeks scroll to it: the card follows. A card under a resting mouse goes.
    const index = cells.current.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0 || dismissed.current) return setTip(null);
    const at = cells.current[index]!.getBoundingClientRect();
    const view = el.getBoundingClientRect();
    if (at.width > 0 && (at.right <= view.left + LABELS || at.left >= view.right)) return setTip(null);
    showTip(index);
  };

  const go = (index: number) => {
    const next = Math.min(days.length - 1, Math.max(0, index));
    setFocus(next);
    cells.current[next]?.focus();
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (days.length === 0) return;
    if (e.key in STEP) go(active + STEP[e.key]!);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(days.length - 1);
    else if (e.key === 'Escape') setTip(null);
    else return;
    e.preventDefault();
  };

  const focused = days[active];
  const hovered = tip ? days[tip.index] : undefined;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink-300">
        <span className="font-semibold tabular-nums text-ink-100">{formatShort(total)} tokens</span> on {activeDays} {activeDays === 1 ? 'day' : 'days'} of use{totalEstimate ? <span className="text-warn">, {totalEstimate}</span> : null}
      </p>

      <div className="rounded-md border border-ink-700 p-3">
        <div ref={box} className="relative">
          {hovered && tip ? (
            <div ref={card} role="tooltip" className="pointer-events-none absolute z-20 w-max max-w-[180px] -translate-x-1/2 -translate-y-full rounded-md border border-ink-600 bg-ink-800 px-2.5 py-1.5 text-center text-xs leading-4 text-ink-100 shadow-lg" style={{ left: tip.x, top: tip.y - 6 }}>
              <span className="block font-semibold tabular-nums">{figureOf(hovered)}</span>
              <span className="block text-ink-300">{DAY_WORDS.format(utc(hovered.day))}</span>
            </div>
          ) : null}
          {/* No padding on the left: days would show through it beside the stuck names. Focus scrolls a day out from under them. */}
          <div ref={scroller} onScroll={onScroll} className="overflow-x-auto overflow-y-hidden py-0.5 pr-0.5" style={{ scrollPaddingLeft: LABELS + GAP, scrollPaddingRight: 2 }}>
            <div
              role="group"
              aria-label="Daily use as a calendar. Arrow keys move between days; Enter or Space reads a day."
              onKeyDown={onKey}
              onPointerLeave={() => setTip(null)}
              className="heat-grid grid w-full"
              style={{
                gridTemplateColumns: `${LABELS}px repeat(${layout.cols}, minmax(var(--heat-min), 1fr))`,
                gridTemplateRows: `${HEAD}px repeat(7, auto)`,
                gap: GAP,
                // As wide as its narrowest columns, not only as wide as the scroller: the weekday names can only stick within this box.
                minWidth: `calc(${LABELS}px + ${layout.cols} * (var(--heat-min) + ${GAP}px))`,
                maxWidth: `calc(${LABELS}px + ${layout.cols} * (var(--heat-max) + ${GAP}px))`,
              }}
            >
              {/* The weekday names stay in view while the weeks scroll under them. */}
              <span aria-hidden className="sticky left-0 z-10 bg-ink-900" style={{ gridColumn: 1, gridRow: '1 / -1' }} />
              {WEEKDAY_ROWS.map(([row, name]) => (
                <span key={name} aria-hidden className="sticky left-0 z-10 h-0 self-center text-xs leading-none text-ink-300" style={{ gridColumn: 1, gridRow: row + 2 }}>
                  <span className="block -translate-y-1/2">{name}</span>
                </span>
              ))}
              {marks.map((m, i) => {
                // A name is about two columns wide. One that starts in the last two ends with the calendar instead: running past it
                // gave a few pixels of sideways scroll.
                const atEnd = m.col > 0 && m.col >= layout.cols - 2;
                return (
                  <span key={`${m.col}-${i}`} aria-hidden className={`w-0 whitespace-nowrap text-xs leading-4 text-ink-300 ${atEnd ? 'flex justify-end justify-self-end' : ''}`} style={{ gridColumn: atEnd ? layout.cols + 1 : m.col + 2, gridRow: 1 }}>
                    {m.label}
                  </span>
                );
              })}
              {days.map((d, i) => {
                const cell = layout.cells[i]!;
                const on = i === selectedIndex;
                return (
                  <button
                    key={d.day}
                    ref={(el) => {
                      cells.current[i] = el;
                    }}
                    type="button"
                    tabIndex={i === active ? 0 : -1}
                    aria-label={`${DAY_WORDS.format(utc(d.day))}: ${d.tokens > 0 ? figureOf(d) : 'no use'}`}
                    aria-pressed={on}
                    data-heat={heatLevel(d.tokens, cuts)}
                    onFocus={(e) => {
                      setFocus(i);
                      // The browser's own scroll on focus counts a day partly under the stuck names, or past the edge, as in view.
                      // This one does not. Keyboard only: moving a day under a pressed mouse button loses the click.
                      if (e.currentTarget.matches(':focus-visible')) e.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
                      showTip(i);
                    }}
                    onBlur={() => setTip(null)}
                    onPointerEnter={() => showTip(i)}
                    onClick={() => {
                      setFocus(i);
                      onSelect(d.day);
                    }}
                    style={{ gridColumn: cell.col + 2, gridRow: cell.row + 2 }}
                    // min-h-0 and min-w-0 undo the 24px floor every button has: at that size the squares overlap. The pointer target
                    // (before:) is 24px across for a 15px square: 4.5px past each edge. Neighbours overlap only in those margins.
                    className={`relative aspect-square min-h-0 w-full min-w-0 rounded-[2px] outline-none before:absolute before:-inset-[4.5px] before:content-[''] hover:ring-1 hover:ring-ink-200 focus-visible:ring-2 focus-visible:ring-ink-100 ${EDGE} ${LEVEL_CLASS[heatLevel(d.tokens, cuts)]} ${on ? 'ring-2 ring-ink-100' : ''}`}
                  />
                );
              })}
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p aria-live="polite" className="flex min-h-5 flex-wrap items-baseline gap-x-2 text-[13px] text-ink-200">
            {focused ? (
              <>
                <span className="font-medium text-ink-100">{DAY_WORDS.format(utc(focused.day))}</span>
                <span className="tabular-nums">{figureOf(focused)}</span>
                {focused.replies > 0 ? <span className="tabular-nums text-ink-300">{formatInt(focused.replies)} {focused.replies === 1 ? 'reply' : 'replies'}</span> : null}
              </>
            ) : null}
          </p>
          {/* Touch users step a day at a time with 44px buttons, so they never need to hit a 21px square exactly. */}
          {focused ? (
            <div className="flex items-center gap-1">
              <IconButton icon={ChevronLeft} label="Previous day" tip="Previous day" className="!h-11 !w-11" disabled={active <= 0} onClick={() => go(active - 1)} />
              <IconButton icon={ChevronRight} label="Next day" tip="Next day" className="!h-11 !w-11" disabled={active >= days.length - 1} onClick={() => go(active + 1)} />
            </div>
          ) : null}
          <div className="flex items-center gap-[3px] text-xs text-ink-300">
            <span className="mr-1">Less</span>
            {([0, 1, 2, 3, 4] as const).map((level) => (
              <span key={level} aria-hidden data-heat={level} className={`inline-block h-3 w-3 rounded-[2px] ${EDGE} ${LEVEL_CLASS[level]}`} />
            ))}
            <span className="ml-1">More</span>
          </div>
        </div>
      </div>
    </div>
  );
}
