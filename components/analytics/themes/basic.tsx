'use client';

import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { UsageDay, UsageKind, UsageReport } from '@/lib/analytics/types';
import { USAGE_KINDS } from '@/lib/analytics/types';
import { estMark, estimateWords } from '../figures';
import { formatShort, gridLayout, shareRound } from '../grid';
import { inkFor, kindHue, type Ink } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';

/**
 * Basic: a plain bar chart and a calendar, with a sentence on top that says what they show. Nothing to learn: the height is the
 * tokens, the colours are the kinds (named in the key), and the axis, dates, average and busiest day are written out. Quiet motion
 * only: the bars rise once. Everything here is pure except the stage, so the layout can be tested without a canvas.
 */

/** Ranges longer than this are drawn as the year calendar. */
export const BASIC_BAR_MAX_DAYS = 120;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const KIND_NAME: Record<UsageKind, string> = {
  chat: 'Chat',
  helper: 'Helper',
  check: 'Checks',
  diagram: 'Diagrams',
  research: 'Research',
  search: 'Search',
  picture: 'Pictures',
  voice: 'Voice',
  other: 'Other',
  elsewhere: 'Other agents',
};

const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);

/** Round axis steps of 1, 2 or 5 times a power of ten: the fewest that give at most three steps above zero. */
export interface BasicAxis {
  max: number;
  step: number;
  ticks: number[];
}

export function niceAxis(peak: number): BasicAxis {
  const top = peak > 0 ? peak : 1000;
  for (let k = 0; k < 16; k++) {
    for (const m of [1, 2, 5]) {
      const step = m * 10 ** k;
      const count = Math.ceil(top / step);
      if (count <= 3) return { max: count * step, step, ticks: Array.from({ length: count + 1 }, (_, i) => i * step) };
    }
  }
  return { max: top, step: top, ticks: [0, top] };
}

export function axisLabel(v: number): string {
  if (v === 0) return '0';
  if (v >= 1e9) return `${v / 1e9}B`;
  if (v >= 1e6) return `${v / 1e6}M`;
  if (v >= 1e3) return `${v / 1e3}k`;
  return String(v);
}

/** The kinds used in the range, biggest first (they stack bottom up in this order), with their share. */
export function kindOrder(report: UsageReport): { kinds: UsageKind[]; totals: number[]; shares: number[] } {
  const sums = new Map<UsageKind, number>();
  for (const d of report.days) {
    for (const k of USAGE_KINDS) {
      const v = d.byKind[k] ?? 0;
      if (v > 0) sums.set(k, (sums.get(k) ?? 0) + v);
    }
  }
  const kinds = [...sums.keys()].sort((a, b) => (sums.get(b) ?? 0) - (sums.get(a) ?? 0));
  const totals = kinds.map((k) => sums.get(k) ?? 0);
  return { kinds, totals, shares: shareRound(totals) };
}

/** A day's tokens split by kind, scaled so the parts add up to the day's own total. */
export function kindSegments(day: UsageDay, order: UsageKind[]): Array<{ kind: UsageKind; tokens: number }> {
  if (day.tokens <= 0) return [];
  const parts = order.map((kind) => ({ kind, tokens: day.byKind[kind] ?? 0 })).filter((p) => p.tokens > 0);
  const sum = parts.reduce((s, p) => s + p.tokens, 0);
  if (sum <= 0) return [{ kind: 'other', tokens: day.tokens }];
  return parts.map((p) => ({ kind: p.kind, tokens: (p.tokens / sum) * day.tokens }));
}

/** Busiest day's index, or null when nothing was used. The first of a tie. */
export function busiestIndex(days: UsageDay[]): number | null {
  let best: number | null = null;
  days.forEach((d, i) => {
    if (d.tokens > 0 && (best === null || d.tokens > days[best]!.tokens)) best = i;
  });
  return best;
}

export function dateLong(day: string): string {
  return dateOf(day).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
}

/** The plain sentence on top of the picture. */
export function basicSentence(report: UsageReport): string {
  const n = report.days.length;
  const at = busiestIndex(report.days);
  if (report.totals.tokens <= 0 || at === null) return `No use in the last ${n} days.`;
  const estimate = estimateWords(report.totals.tokens, report.totals.estimatedTokens);
  return `You used ${formatShort(report.totals.tokens)} tokens${estimate ? ` (${estimate})` : ''} in ${n > BASIC_BAR_MAX_DAYS ? 'the last year' : `${n} days`}, most on ${dateLong(report.days[at]!.day)}.`;
}

export interface DateLabel {
  index: number;
  text: string;
  row: 1 | 2;
}

/** Dates along the bottom: every day for a week, every seventh day for a month, the first of each month for a quarter. Today is always named. */
export function dateLabels(days: UsageDay[]): DateLabel[] {
  const n = days.length;
  const out: DateLabel[] = [];
  if (n === 0) return out;
  if (n <= 7) {
    days.forEach((d, i) => {
      const dt = dateOf(d.day);
      out.push({ index: i, text: i === n - 1 ? 'Today' : WEEKDAYS[dt.getUTCDay()]!, row: 1 });
      out.push({ index: i, text: String(dt.getUTCDate()), row: 2 });
    });
    return out;
  }
  if (n <= 40) {
    days.forEach((d, i) => {
      if (i % 7 === 0 && i <= n - 4) out.push({ index: i, text: `${dateOf(d.day).getUTCDate()} ${MONTHS[dateOf(d.day).getUTCMonth()]}`, row: 1 });
    });
  } else {
    days.forEach((d, i) => {
      const dt = dateOf(d.day);
      if (dt.getUTCDate() === 1 && i <= n - 6) {
        const year = dt.getUTCMonth() === 0 ? ` ${dt.getUTCFullYear()}` : '';
        out.push({ index: i, text: `${MONTHS[dt.getUTCMonth()]}${year}`, row: 1 });
      }
    });
  }
  out.push({ index: n - 1, text: 'Today', row: 1 });
  return out;
}

export interface BasicBar {
  index: number;
  x: number;
  w: number;
  segs: Array<{ kind: UsageKind; y: number; h: number }>;
}

export interface BasicBarLayout {
  kind: 'bars';
  width: number;
  height: number;
  left: number;
  top: number;
  plotW: number;
  plotH: number;
  pitch: number;
  count: number;
  axis: BasicAxis;
  ticks: Array<{ v: number; y: number; label: string }>;
  bars: BasicBar[];
  labels: Array<{ key: string; x: number; y: number; text: string; anchor: 'middle' | 'end' }>;
  avg: number;
  avgY: number | null;
  peak: number;
  /** “(est.)” after the average and the busiest day's figure, where they hold an estimate. */
  avgMark: string;
  peakMark: string;
  busiest: number | null;
  today: number;
}

export function basicBars(report: UsageReport, w: number, phone: boolean, order: UsageKind[]): BasicBarLayout {
  const days = report.days;
  const n = days.length;
  const left = phone ? 44 : 56;
  const right = phone ? 10 : 16;
  const top = 36;
  const plotH = phone ? 200 : 260;
  const bottom = 48;
  const plotW = Math.max(1, w - left - right);
  const pitch = plotW / Math.max(1, n);
  const peak = days.reduce((m, d) => Math.max(m, d.tokens), 0);
  const axis = niceAxis(peak);
  const yOf = (v: number) => top + plotH - (v / axis.max) * plotH;
  const barW = Math.min(24, Math.max(1, pitch - (pitch >= 6 ? 2 : 1)));
  const bars: BasicBar[] = days.map((d, i) => {
    let base = top + plotH;
    const segs = kindSegments(d, order).map((s) => {
      const h = (s.tokens / axis.max) * plotH;
      const seg = { kind: s.kind, y: base - h, h };
      base -= h;
      return seg;
    });
    return { index: i, x: left + i * pitch + (pitch - barW) / 2, w: barW, segs };
  });
  const row1 = top + plotH + 20;
  const labels = dateLabels(days).map((l) => {
    const isToday = l.text === 'Today' && n > 7;
    const x = isToday ? left + plotW : left + (l.index + 0.5) * pitch;
    const y = l.row === 1 ? row1 : row1 + 17;
    return { key: `${l.row}-${l.index}-${l.text}`, x, y, text: l.text, anchor: isToday ? ('end' as const) : ('middle' as const) };
  });
  const avg = n > 0 ? days.reduce((s, d) => s + d.tokens, 0) / n : 0;
  const busiest = busiestIndex(days);
  return {
    kind: 'bars',
    width: w,
    height: top + plotH + bottom,
    left,
    top,
    plotW,
    plotH,
    pitch,
    count: n,
    axis,
    ticks: axis.ticks.map((v) => ({ v, y: yOf(v), label: axisLabel(v) })),
    bars,
    labels,
    avg,
    avgY: avg > 0 ? yOf(avg) : null,
    peak,
    avgMark: estMark(days),
    peakMark: busiest === null ? '' : estMark([days[busiest]!]),
    busiest,
    today: n - 1,
  };
}

export interface BasicYearLayout {
  kind: 'year';
  width: number;
  height: number;
  x0: number;
  top: number;
  pitch: number;
  /** Weeks across, and the height from one half of the year to the next when it is drawn in two. */
  cols: number;
  bandH: number;
  cells: Array<{ index: number; x: number; y: number; size: number; step: number }>;
  months: Array<{ x: number; y: number; text: string }>;
  weekdays: Array<{ y: number; text: string }>;
  dayAt: Map<string, number>;
  busiest: number | null;
  today: number;
}

/** A level for each day: 0 for none, then four steps with as many days in each, so one very busy day does not make the rest look alike. */
export function yearSteps(days: UsageDay[]): number[] {
  const used = days.map((d) => d.tokens).filter((tokens) => tokens > 0).sort((a, b) => a - b);
  return days.map(({ tokens }) => (tokens > 0 ? Math.min(4, 1 + Math.floor((used.indexOf(tokens) / used.length) * 4)) : 0));
}

export function basicYear(days: UsageDay[], w: number, phone: boolean): BasicYearLayout {
  const grid = gridLayout(days);
  const labelW = phone ? 34 : 40;
  const top = 22;
  const avail = Math.max(1, w - labelW - 8);
  // On a phone a whole year in one strip is too small to read or to tap: its two halves stand under each other.
  const bands = phone && grid.cols > 27 ? 2 : 1;
  const cols = Math.ceil(grid.cols / bands);
  const pitch = Math.min(20, avail / cols);
  const bandH = 7 * pitch + 30;
  const topOf = (band: number) => top + band * bandH;
  const steps = yearSteps(days);
  const size = pitch * 0.8;
  const x0 = labelW + Math.max(0, (avail - cols * pitch) / 2);
  const dayAt = new Map<string, number>();
  const cells = grid.cells.map((c) => {
    dayAt.set(`${c.col},${c.row}`, c.index);
    return {
      index: c.index,
      x: x0 + (c.col % cols) * pitch + (pitch - size) / 2,
      y: topOf(Math.floor(c.col / cols)) + c.row * pitch + (pitch - size) / 2,
      size,
      step: steps[c.index] ?? 0,
    };
  });
  const months: BasicYearLayout['months'] = [];
  let lastX = -Infinity;
  let lastBand = 0;
  for (const c of grid.cells) {
    if (dateOf(days[c.index]!.day).getUTCDate() > 7) continue;
    const band = Math.floor(c.col / cols);
    const x = x0 + (c.col % cols) * pitch;
    if (band === lastBand && x - lastX < 30) continue;
    // A name must end inside the picture.
    if (x > w - 26) continue;
    lastX = x;
    lastBand = band;
    months.push({ x, y: topOf(band) - 8, text: MONTHS[dateOf(days[c.index]!.day).getUTCMonth()]! });
  }
  const weekdays = Array.from({ length: bands }, (_, band) => [
    { row: 1, text: 'Mon' },
    { row: 3, text: 'Wed' },
    { row: 5, text: 'Fri' },
  ].map((r) => ({ y: topOf(band) + r.row * pitch + pitch / 2 + 4, text: r.text }))).flat();
  return {
    kind: 'year',
    width: w,
    height: topOf(bands - 1) + 7 * pitch + 6,
    x0,
    top,
    pitch,
    cols,
    bandH,
    cells,
    months,
    weekdays,
    dayAt,
    busiest: busiestIndex(days),
    today: days.length - 1,
  };
}

export type BasicLayout = BasicBarLayout | BasicYearLayout;

/** The day under a point of the drawing (in drawing units), or null. The whole column or the whole cell row counts, so targets are big. */
export function basicHit(L: BasicLayout, x: number, y: number): number | null {
  if (L.kind === 'bars') {
    if (x < L.left || x >= L.left + L.plotW || y < 0 || y > L.height || L.count === 0) return null;
    return Math.min(L.count - 1, Math.floor((x - L.left) / L.pitch));
  }
  const col = Math.floor((x - L.x0) / L.pitch);
  const band = Math.floor((y - L.top) / L.bandH);
  const row = Math.floor((y - L.top - band * L.bandH) / L.pitch);
  if (band < 0 || col < 0 || col >= L.cols || row > 6) return null;
  return L.dayAt.get(`${band * L.cols + col},${row}`) ?? null;
}

function withAlpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

const RISE_CSS = '@keyframes basicRise { from { transform: scaleY(0); } to { transform: scaleY(1); } }';
const RISE_STYLE = { animation: 'basicRise 400ms ease-out both', transformBox: 'view-box' } as const;

function BasicStage({ report, dark, reduced, phone, picked, onPick, preview, replayToken }: StageProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState(0);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el || preview) return;
    const read = () => setMeasured(el.clientWidth);
    read();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [preview]);

  const ink: Ink = inkFor(dark);
  const days = report.days;
  const yearView = days.length > BASIC_BAR_MAX_DAYS;
  // A picker preview is drawn at a fixed phone width, with no text: the picture only.
  const width = preview ? 360 : Math.round(measured || (phone ? 360 : 1280));
  const layoutPhone = preview ? true : phone;
  const order = useMemo(() => kindOrder(report), [report]);
  const L = useMemo<BasicLayout>(
    () => (yearView ? basicYear(days, width, layoutPhone) : basicBars(report, width, layoutPhone, order.kinds)),
    [yearView, days, report, width, layoutPhone, order],
  );
  const sentence = basicSentence(report);

  const pointAt = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    onPick(basicHit(L, (e.clientX - rect.left) * (L.width / rect.width), (e.clientY - rect.top) * (L.height / rect.height)));
  };

  const svg = (
    <svg
      role="img"
      aria-label={preview ? 'Basic: bars for each day' : `${sentence} Bars or a calendar by day, with the axis, the average and the busiest day named in the text.`}
      tabIndex={preview ? -1 : 0}
      viewBox={`0 0 ${L.width} ${L.height}`}
      preserveAspectRatio="xMidYMid meet"
      style={preview ? { width: '100%', height: 64, display: 'block' } : { width: '100%', height: 'auto', display: 'block' }}
      className="touch-manipulation rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
      onPointerMove={preview ? undefined : pointAt}
      onPointerDown={preview ? undefined : pointAt}
      onPointerLeave={preview ? undefined : () => onPick(null)}
    >
      {reduced ? null : <style>{RISE_CSS}</style>}
      {L.kind === 'bars' ? (
        <BarsDrawing L={L} ink={ink} dark={dark} reduced={reduced} picked={picked} replayToken={replayToken} preview={!!preview} />
      ) : (
        <YearDrawing L={L} ink={ink} dark={dark} picked={picked} />
      )}
    </svg>
  );

  if (preview) return svg;

  const kinds = order.kinds.map((k, i) => ({ kind: k, name: KIND_NAME[k], share: order.shares[i] ?? 0 }));
  return (
    <div ref={wrap} className="flex min-w-0 flex-col gap-3">
      <p className="text-[15px] leading-6 text-ink-100">{sentence}</p>
      {svg}
      {yearView ? (
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-300">
          <span>Less</span>
          {[0, 1, 2, 3, 4].map((s) => (
            <span key={s} aria-hidden className="inline-block h-3 w-3 rounded-[3px]" style={{ background: stepFill(s, dark, ink) }} />
          ))}
          <span>More</span>
        </div>
      ) : (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-200" aria-label="Colour key">
          {kinds.length === 0 ? <li className="text-ink-300">Nothing used in this range.</li> : null}
          {kinds.map((k) => (
            <li key={k.kind} className="flex items-center gap-1.5">
              <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: kindHue(k.kind, dark) }} />
              <span>{k.name}</span>
              <span className="text-ink-300">{k.share}%</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function stepFill(step: number, dark: boolean, ink: Ink): string {
  if (step === 0) return ink.empty;
  return withAlpha(kindHue('chat', dark), [0.3, 0.5, 0.72, 1][step - 1] ?? 1);
}

function BarsDrawing({ L, ink, dark, reduced, picked, replayToken, preview }: { L: BasicBarLayout; ink: Ink; dark: boolean; reduced: boolean; picked: number | null; replayToken: number; preview: boolean }) {
  const bottom = L.top + L.plotH;
  const pickedBar = picked !== null ? L.bars[picked] : undefined;
  return (
    <g>
      {!preview
        ? L.ticks.map((t) => (
            <g key={t.v}>
              <line x1={L.left} x2={L.left + L.plotW} y1={t.y} y2={t.y} stroke={ink.rule} strokeWidth={1} />
              <text x={L.left - 8} y={t.y + 4.5} textAnchor="end" fontSize={13} fill={ink.muted} style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
                {t.label}
              </text>
            </g>
          ))
        : null}
      {pickedBar && !preview ? <rect x={L.left + pickedBar.index * L.pitch} y={L.top} width={L.pitch} height={L.plotH} fill={ink.rule} opacity={0.5} /> : null}
      <g key={replayToken}>
        {L.bars.map((b) => {
          const style = reduced || preview ? undefined : { ...RISE_STYLE, transformOrigin: `${b.x + b.w / 2}px ${bottom}px` };
          return (
            <g key={b.index} style={style}>
              {b.segs.map((s, i) => (
                <rect key={`${s.kind}-${i}`} x={b.x} y={s.y} width={b.w} height={Math.max(0, s.h)} fill={kindHue(s.kind, dark)} stroke={ink.panel} strokeWidth={1} />
              ))}
            </g>
          );
        })}
      </g>
      {pickedBar && pickedBar.segs.length > 0 && !preview ? (
        <rect x={pickedBar.x - 1} y={pickedBar.segs[pickedBar.segs.length - 1]!.y - 1} width={pickedBar.w + 2} height={bottom - pickedBar.segs[pickedBar.segs.length - 1]!.y + 2} fill="none" stroke={ink.text} strokeWidth={1.5} />
      ) : null}
      {L.avgY !== null && !preview ? (
        <g>
          <line x1={L.left} x2={L.left + L.plotW} y1={L.avgY} y2={L.avgY} stroke={ink.muted} strokeWidth={1.5} strokeDasharray="6 4" />
          <AverageTag L={L} ink={ink} />
        </g>
      ) : null}
      {L.busiest !== null && !preview ? <BusiestTag L={L} ink={ink} dark={dark} /> : null}
      {!preview
        ? L.labels.map((l) => (
            <text key={l.key} x={l.x} y={l.y} textAnchor={l.anchor} fontSize={13} fill={l.text === 'Today' ? ink.text : ink.muted} fontWeight={l.text === 'Today' ? 600 : 400} style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
              {l.text}
            </text>
          ))
        : null}
    </g>
  );
}

/** The average is named above the plot, with its dashed swatch, so it never covers a bar. */
function AverageTag({ L, ink }: { L: BasicBarLayout; ink: Ink }) {
  const text = `Average ${formatShort(L.avg)} a day${L.avgMark}`;
  return (
    <g>
      <line x1={L.left} x2={L.left + 22} y1={11} y2={11} stroke={ink.muted} strokeWidth={1.5} strokeDasharray="6 4" />
      <text x={L.left + 30} y={15} fontSize={13} fill={ink.text} style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
        {text}
      </text>
    </g>
  );
}

function BusiestTag({ L, ink, dark }: { L: BasicBarLayout; ink: Ink; dark: boolean }) {
  const bar = L.bars[L.busiest ?? -1];
  if (!bar) return null;
  const top = bar.segs.length ? bar.segs[bar.segs.length - 1]!.y : L.top + L.plotH;
  const cx = bar.x + bar.w / 2;
  // Keep the value inside the picture at either edge.
  const half = L.peakMark ? 48 : 24;
  const x = Math.min(L.width - half, Math.max(L.left + half, cx));
  return (
    <g>
      <circle cx={cx} cy={top} r={3} fill={kindHue('chat', dark)} stroke={ink.panel} strokeWidth={1} />
      <text x={x} y={top - 8} textAnchor="middle" fontSize={13} fontWeight={600} fill={ink.text} style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
        {formatShort(L.peak)}
        {L.peakMark}
      </text>
    </g>
  );
}

function YearDrawing({ L, ink, dark, picked }: { L: BasicYearLayout; ink: Ink; dark: boolean; picked: number | null }) {
  const cellAt = (index: number | null) => (index === null ? undefined : L.cells.find((c) => c.index === index));
  const pickedCell = cellAt(picked);
  const busy = cellAt(L.busiest);
  const today = cellAt(L.today);
  return (
    <g>
      {L.weekdays.map((w) => (
        <text key={`${w.text}-${w.y}`} x={0} y={w.y} fontSize={13} fill={ink.muted} style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
          {w.text}
        </text>
      ))}
      {L.months.map((m) => (
        <text key={`${m.text}-${m.x}-${m.y}`} x={m.x} y={m.y} fontSize={13} fill={ink.muted} style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
          {m.text}
        </text>
      ))}
      {L.cells.map((c) => (
        <rect key={c.index} x={c.x} y={c.y} width={c.size} height={c.size} rx={2} fill={stepFill(c.step, dark, ink)} />
      ))}
      {busy ? <rect x={busy.x - 1} y={busy.y - 1} width={busy.size + 2} height={busy.size + 2} rx={3} fill="none" stroke={ink.text} strokeWidth={1.5} /> : null}
      {today ? <rect x={today.x - 0.5} y={today.y - 0.5} width={today.size + 1} height={today.size + 1} rx={2} fill="none" stroke={ink.accent} strokeWidth={1} /> : null}
      {pickedCell ? <rect x={pickedCell.x - 1} y={pickedCell.y - 1} width={pickedCell.size + 2} height={pickedCell.size + 2} rx={3} fill="none" stroke={ink.text} strokeWidth={2} /> : null}
    </g>
  );
}

export const basicTheme: AnalyticsTheme = {
  id: 'basic',
  name: 'Basic',
  blurb: 'Plain bars, one for each day, with the axis and the average named',
  Stage: BasicStage,
  chart: { barRadius: 3, barEase: 'ease-out', lineDash: [6, 4], lineGlow: false },
};

