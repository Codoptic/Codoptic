import type { UsageDay, UsageReport } from '@/lib/analytics/types';

/**
 * Shared geometry and arithmetic for every theme. Days are placed by their calendar date: a column per week (weeks start on
 * Sunday, as the year grid on GitHub does) and a row per weekday. Dates are read as UTC so no time zone can shift a day.
 */

export interface GridCell {
  /** Index into `report.days`. */
  index: number;
  day: string;
  col: number;
  row: number;
  tokens: number;
  /** 0 to 1, linear in tokens against the busiest day. */
  level: number;
}

export interface GridLayout {
  cells: GridCell[];
  cols: number;
  rows: 7;
  /** The busiest day's token count, or 0 when nothing was used. */
  max: number;
}

const DAY_MS = 86_400_000;

function utcDay(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

export function weekdayOf(day: string): number {
  return new Date(utcDay(day)).getUTCDay();
}

export function gridLayout(days: UsageDay[]): GridLayout {
  if (days.length === 0) return { cells: [], cols: 1, rows: 7, max: 0 };
  const head = days[0]!;
  const first = utcDay(head.day);
  // Column zero is the week that holds the first day: its Sunday is `firstSunday`.
  const firstSunday = first - weekdayOf(head.day) * DAY_MS;
  const max = days.reduce((m, d) => Math.max(m, d.tokens), 0);
  const cells: GridCell[] = days.map((d, index) => {
    const t = utcDay(d.day);
    return {
      index,
      day: d.day,
      col: Math.floor((t - firstSunday) / (7 * DAY_MS)),
      row: weekdayOf(d.day),
      tokens: d.tokens,
      level: max > 0 ? d.tokens / max : 0,
    };
  });
  const cols = cells.reduce((m, c) => Math.max(m, c.col + 1), 1);
  return { cells, cols, rows: 7, max };
}

/**
 * The snake's route: every day with use, oldest first, except that the busiest day is eaten last. Each day appears once.
 * Returned as indexes into `report.days`.
 */
export function snakeOrder(days: UsageDay[]): number[] {
  const active = days.map((d, i) => ({ d, i })).filter((x) => x.d.tokens > 0);
  if (active.length === 0) return [];
  let busiest = active[0]!;
  for (const x of active) if (x.d.tokens > busiest.d.tokens) busiest = x;
  return [...active.filter((x) => x !== busiest).map((x) => x.i), busiest.i];
}

/** Whole tokens with separators, exact, for tooltips and the table. */
export function formatInt(n: number): string {
  return Math.round(n).toLocaleString('en-AU');
}

/** Short forms for headers: 1.2M, 340k. */
export function formatShort(n: number): string {
  const abs = Math.abs(n);
  // The limits sit half a step early, so a figure that rounds up takes the next unit (1.0M, never 1000k).
  if (abs >= 999.5e6) return `${(n / 1e9).toFixed(abs >= 9.95e9 ? 0 : 1)}B`;
  if (abs >= 999.5e3) return `${(n / 1e6).toFixed(abs >= 9.95e6 ? 0 : 1)}M`;
  if (abs >= 999.5) return `${(n / 1e3).toFixed(abs >= 9.95e3 ? 0 : 1)}k`;
  return formatInt(n);
}

/** Percentages that add to exactly 100 after rounding (largest remainder). */
export function shareRound(values: number[]): number[] {
  const total = values.reduce((s, v) => s + v, 0);
  if (total <= 0) return values.map(() => 0);
  const raw = values.map((v) => (v / total) * 100);
  const floors = raw.map((r) => Math.floor(r));
  let left = 100 - floors.reduce((s, v) => s + v, 0);
  const order = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).sort((a, b) => b.rem - a.rem);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    left -= 1;
  }
  return floors;
}

/** The sentence every theme puts in its text summary, so the picture and the words quote the same totals. */
export function summaryLine(report: UsageReport, rangeWord: string): string {
  const t = report.totals;
  if (t.tokens === 0) return `No use in ${rangeWord}.`;
  const share = t.estimatedShare < 0.01 ? 'Less than 1%' : `About ${Math.round(t.estimatedShare * 100)}%`;
  const estimated = t.estimatedShare > 0 ? ` ${share} is estimated from text, marked “est.”.` : '';
  return `${formatInt(t.tokens)} tokens in ${rangeWord}, on ${t.activeDays} active ${t.activeDays === 1 ? 'day' : 'days'}.${estimated}`;
}

/** Days the bars and lines show at least. */
const LEAST_DAYS = 14;

/**
 * The report from the first day something was used. A year with five days of use drew five bars of one pixel at the edge of a phone.
 * The picture above and the table keep every day.
 */
export function fromFirstUse(report: UsageReport): UsageReport {
  const first = report.days.findIndex((day) => day.tokens > 0);
  const from = Math.max(0, Math.min(first < 0 ? 0 : first, report.days.length - LEAST_DAYS));
  return from ? { ...report, days: report.days.slice(from) } : report;
}
