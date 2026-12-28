'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { UsageDay } from '@/lib/analytics/types';
import { formatInt, gridLayout, type GridCell } from './grid';
import { heatCuts, heatLevel, type HeatLevel } from './heat';

/**
 * A calendar of the range: a column per week, a row per weekday, one square a day. The colour is the day's quartile of use; a day
 * with no use is an outline, so the two are told apart by shape as well as colour. Each square is a button with its date and figure
 * in its name. Arrow keys move (down and up by a day, left and right by a week), Home and End go to the ends, and the readout
 * above the grid shows the figure for the day with focus.
 */

const CELL = 14;
const GAP = 3;
const HEAD = 16;
const LEVEL_CLASS: Record<HeatLevel, string> = {
  0: 'border border-ink-500 bg-transparent',
  // Level 1 is 3:1 or more against the ground in both themes (WCAG non-text contrast); each step is a clear, lighter-to-full fill.
  1: 'bg-accent/65',
  2: 'bg-accent/80',
  3: 'bg-accent/90',
  4: 'bg-accent',
};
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
  const selectedIndex = selected ? days.findIndex((d) => d.day === selected) : -1;
  // Where the keyboard starts: the chosen day, else the latest day with use, else the latest day.
  const startIndex = useMemo(() => {
    if (selectedIndex >= 0) return selectedIndex;
    for (let i = days.length - 1; i >= 0; i--) if (days[i]!.tokens > 0) return i;
    return Math.max(0, days.length - 1);
  }, [days, selectedIndex]);
  const [focus, setFocus] = useState<number | null>(null);
  const active = Math.min(Math.max(0, focus ?? startIndex), Math.max(0, days.length - 1));
  const cells = useRef<Array<HTMLButtonElement | null>>([]);
  const scroller = useRef<HTMLDivElement>(null);

  // The most recent weeks are the ones in view; older weeks scroll in from the left on a narrow screen.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [days]);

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
    else return;
    e.preventDefault();
  };

  const focused = days[active];
  const gridRows = { gridTemplateRows: `${HEAD}px repeat(7, ${CELL}px)`, rowGap: GAP };

  return (
    <div className="flex flex-col gap-3">
      <p aria-live="polite" className="flex min-h-6 flex-wrap items-baseline gap-x-2 text-sm text-ink-200">
        {focused ? (
          <>
            <span className="font-medium text-ink-100">{DAY_WORDS.format(utc(focused.day))}</span>
            <span className="tabular-nums">{focused.tokens > 0 ? `${formatInt(focused.tokens)} tokens` : 'No use'}</span>
            {focused.replies > 0 ? <span className="tabular-nums text-ink-300">{formatInt(focused.replies)} {focused.replies === 1 ? 'reply' : 'replies'}</span> : null}
          </>
        ) : null}
      </p>

      <div className="flex gap-2">
        <div aria-hidden className="grid w-9 shrink-0 py-[9px] text-[13px] leading-4 text-ink-300" style={gridRows}>
          {WEEKDAY_ROWS.map(([row, name]) => (
            <span key={name} className="self-center" style={{ gridRow: row + 2 }}>
              {name}
            </span>
          ))}
        </div>
        {/* The padding holds each day's larger touch area; without it the box grows scrollbars of its own. */}
        <div ref={scroller} className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden p-[9px]">
          <div role="group" aria-label="Daily use as a calendar. Arrow keys move between days; Enter or Space reads a day." onKeyDown={onKey} className="inline-grid" style={{ ...gridRows, gridTemplateColumns: `repeat(${layout.cols}, ${CELL}px)`, columnGap: GAP }}>
            {marks.map((m, i) => (
              <span key={`${m.col}-${i}`} aria-hidden className="whitespace-nowrap text-[13px] leading-4 text-ink-300" style={{ gridColumn: m.col + 1, gridRow: 1 }}>
                {m.label}
              </span>
            ))}
            {days.map((d, i) => {
              const cell = layout.cells[i]!;
              const level = heatLevel(d.tokens, cuts);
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
                  onFocus={() => setFocus(i)}
                  onClick={() => {
                    setFocus(i);
                    onSelect(d.day);
                  }}
                  style={{ gridColumn: cell.col + 1, gridRow: cell.row + 2 }}
                  className={`relative h-[14px] w-[14px] rounded-[3px] outline-none before:absolute before:-inset-[9px] before:content-[''] focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-ink-900 ${LEVEL_CLASS[level]} ${on ? 'ring-2 ring-ink-100 ring-offset-1 ring-offset-ink-900' : ''}`}
                />
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 text-[13px] text-ink-300">
        <span>No use</span>
        <span aria-hidden className="inline-block h-3.5 w-3.5 rounded-[3px] border border-ink-500" />
        <span>Less</span>
        {([1, 2, 3, 4] as const).map((level) => (
          <span key={level} aria-hidden className={`inline-block h-3.5 w-3.5 rounded-[3px] ${LEVEL_CLASS[level]}`} />
        ))}
        <span>More</span>
      </div>
    </div>
  );
}
