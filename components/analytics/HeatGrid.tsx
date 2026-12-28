'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { UsageDay } from '@/lib/analytics/types';
import { formatInt, formatShort, gridLayout, type GridCell } from './grid';
import { heatCuts, heatLevel, type HeatLevel } from './heat';

/**
 * A contribution calendar: a column per week, a row per weekday, one square a day. The colour is the day's quartile of use; a day
 * with no use is a quiet grey square. Each square is a button with its date and figure in its name. Arrow keys move (down and up
 * by a day, left and right by a week), Home and End go to the ends. The card above a square and the readout under the title show
 * the day under the pointer or with focus.
 */

/** Squares grow with the room there is, between these sizes. Narrower than that, the weeks scroll. */
const CELL_MIN = 11;
const CELL_MAX = 15;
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
const figureOf = (d: UsageDay) => (d.tokens > 0 ? `${formatInt(d.tokens)} tokens` : 'No use');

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
  const scroller = useRef<HTMLDivElement>(null);

  // The most recent weeks are the ones in view; older weeks scroll in from the left on a narrow screen.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [days]);

  /** The card sits over its square, and is kept inside the calendar's width. */
  const showTip = (index: number) => {
    const cell = cells.current[index];
    const frame = box.current;
    if (!cell || !frame) return;
    const at = cell.getBoundingClientRect();
    const around = frame.getBoundingClientRect();
    const half = 90;
    const x = Math.min(Math.max(at.left - around.left + at.width / 2, half), Math.max(half, around.width - half));
    setTip({ index, x, y: at.top - around.top });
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
        <span className="font-semibold tabular-nums text-ink-100">{formatShort(total)} tokens</span> on {activeDays} {activeDays === 1 ? 'day' : 'days'} of use
      </p>

      <div className="rounded-md border border-ink-700 p-3">
        <div ref={box} className="relative">
          {hovered && tip ? (
            <div role="tooltip" className="pointer-events-none absolute z-20 w-max max-w-[180px] -translate-x-1/2 -translate-y-full rounded-md border border-ink-600 bg-ink-800 px-2.5 py-1.5 text-center text-xs leading-4 text-ink-100 shadow-lg" style={{ left: tip.x, top: tip.y - 6 }}>
              <span className="block font-semibold tabular-nums">{figureOf(hovered)}</span>
              <span className="block text-ink-300">{DAY_WORDS.format(utc(hovered.day))}</span>
            </div>
          ) : null}
          <div ref={scroller} onScroll={() => setTip(null)} className="overflow-x-auto overflow-y-hidden p-0.5">
            <div
              role="group"
              aria-label="Daily use as a calendar. Arrow keys move between days; Enter or Space reads a day."
              onKeyDown={onKey}
              onPointerLeave={() => setTip(null)}
              className="grid w-full"
              style={{
                gridTemplateColumns: `${LABELS}px repeat(${layout.cols}, minmax(${CELL_MIN}px, 1fr))`,
                gridTemplateRows: `${HEAD}px repeat(7, auto)`,
                gap: GAP,
                maxWidth: LABELS + layout.cols * (CELL_MAX + GAP),
              }}
            >
              {/* The weekday names stay in view while the weeks scroll under them. */}
              <span aria-hidden className="sticky left-0 z-10 bg-ink-900" style={{ gridColumn: 1, gridRow: '1 / -1' }} />
              {WEEKDAY_ROWS.map(([row, name]) => (
                <span key={name} aria-hidden className="sticky left-0 z-10 h-0 self-center text-xs leading-none text-ink-300" style={{ gridColumn: 1, gridRow: row + 2 }}>
                  <span className="block -translate-y-1/2">{name}</span>
                </span>
              ))}
              {marks.map((m, i) => (
                <span key={`${m.col}-${i}`} aria-hidden className="w-0 whitespace-nowrap text-xs leading-4 text-ink-300" style={{ gridColumn: m.col + 2, gridRow: 1 }}>
                  {m.label}
                </span>
              ))}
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
                    aria-label={`${DAY_WORDS.format(utc(d.day))}: ${d.tokens > 0 ? `${formatInt(d.tokens)} tokens` : 'no use'}`}
                    aria-current={on ? 'date' : undefined}
                    onFocus={() => {
                      setFocus(i);
                      showTip(i);
                    }}
                    onBlur={() => setTip(null)}
                    onPointerEnter={() => showTip(i)}
                    onClick={() => {
                      setFocus(i);
                      onSelect(d.day);
                    }}
                    style={{ gridColumn: cell.col + 2, gridRow: cell.row + 2 }}
                    // min-h-0 and min-w-0 undo the 24px floor every button has: at that size the squares overlap. The target is
                    // the square plus half the gap on each side, so neighbours never cover each other.
                    className={`relative aspect-square min-h-0 w-full min-w-0 rounded-[2px] outline-none before:absolute before:-inset-[1.5px] before:content-[''] hover:ring-1 hover:ring-ink-200 focus-visible:ring-2 focus-visible:ring-ink-100 ${EDGE} ${LEVEL_CLASS[heatLevel(d.tokens, cuts)]} ${on ? 'ring-2 ring-ink-100' : ''}`}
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
          <div className="flex items-center gap-[3px] text-xs text-ink-300">
            <span className="mr-1">Less</span>
            {([0, 1, 2, 3, 4] as const).map((level) => (
              <span key={level} aria-hidden className={`inline-block h-3 w-3 rounded-[2px] ${EDGE} ${LEVEL_CLASS[level]}`} />
            ))}
            <span className="ml-1">More</span>
          </div>
        </div>
      </div>
    </div>
  );
}
