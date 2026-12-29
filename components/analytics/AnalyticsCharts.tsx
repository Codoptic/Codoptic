'use client';

import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import type { UsageReport } from '@/lib/analytics/types';
import { agentName } from '@/lib/agents/outside/types';
import { USAGE_KINDS } from '@/lib/analytics/types';
import { formatInt, formatShort, shareRound } from './grid';
import { estMark, estimateOf } from './figures';
import { kindHue, modelHue, inkFor } from './palette';
import { shade } from './themes/paint';
import type { ChartStyle } from './themes';
import { KIND_LABEL } from './figures';

export type GroupBy = 'kind' | 'model' | 'agent';

/** One series in a stacked bar or a line: its key, the word shown for it, and its colour. */
interface Series {
  key: string;
  label: string;
  colour: string;
}

const OTHER = 'Other';
const TOP_MODELS = 5;
/** Plot space in SVG units; the SVG stretches to the width of the page. */
const W = 1000;
const PLOT_TOP = 10;
const PLOT_BOTTOM = 22;

/** The series for a grouping. Models beyond the top five are grouped as "Other", so a line chart never has more than six lines. */
export function seriesFor(report: UsageReport, by: GroupBy, dark: boolean): Series[] {
  if (by === 'kind') {
    return USAGE_KINDS.filter((k) => report.days.some((d) => (d.byKind[k] ?? 0) > 0)).map((k) => ({ key: k, label: KIND_LABEL[k], colour: kindHue(k, dark) }));
  }
  if (by === 'agent') {
    return report.agents.map((a, i) => ({ key: a.agent, label: agentName(a.agent), colour: modelHue(i, dark) }));
  }
  const top = report.models.slice(0, TOP_MODELS);
  const series: Series[] = top.map((m, i) => ({ key: m.model, label: m.model, colour: modelHue(i, dark) }));
  if (report.models.length > TOP_MODELS) series.push({ key: OTHER, label: OTHER, colour: kindHue('other', dark) });
  return series;
}

/** Tokens for one series on one day. "Other" is every model outside the top five. */
export function valueFor(day: UsageReport['days'][number], by: GroupBy, key: string, topModels: string[]): number {
  if (by === 'kind') return day.byKind[key as keyof typeof day.byKind] ?? 0;
  if (by === 'agent') return day.byAgent[key as keyof typeof day.byAgent] ?? 0;
  if (key !== OTHER) return day.byModel[key] ?? 0;
  return Object.entries(day.byModel).reduce((sum, [model, tokens]) => (topModels.includes(model) ? sum : sum + tokens), 0);
}

/** Dates as the reader sees them: "22 Mar" (the day strings are plain calendar days, so UTC reads them without a shift). */
export function shortDay(day: string | undefined): string {
  if (!day) return '';
  return new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
}

/** True when the person has asked for less motion. Read once; the charts follow it at their next draw. */
function useReducedMotion(): boolean {
  // Read on the first render: the charts only draw in the browser, after the page has loaded.
  const [reduced] = useState(() => (typeof window !== 'undefined' ? (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false) : false));
  return reduced;
}

/**
 * Shared by both charts. The hover (or the press) shows a readout; a tap or the arrow keys choose the day that the breakdown
 * below the page shows. Escape clears the choice. The entrance is short, and none runs with reduced motion.
 */
function useChartState(report: UsageReport, selected: number | null, onSelect: ((index: number | null) => void) | undefined) {
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const reduced = useReducedMotion();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, [report]);
  const n = report.days.length;
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (n === 0) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const step = e.key === 'ArrowRight' ? 1 : -1;
      onSelect?.(Math.max(0, Math.min(n - 1, (selected ?? (step > 0 ? -1 : n)) + step)));
    } else if (e.key === 'Escape') {
      onSelect?.(null);
      setHover(null);
    } else {
      return;
    }
    e.preventDefault();
  };
  return { hover, setHover, focus, setFocus, onKey, shown: ready || reduced, reduced };
}

/** The value list at the crosshair: the day, then each series' tokens that day, largest first. */
function ReadOut({ report, series, by, picked, x }: { report: UsageReport; series: Series[]; by: GroupBy; picked: number; x: number }) {
  const day = report.days[picked];
  if (!day) return null;
  const topModels = report.models.slice(0, TOP_MODELS).map((m) => m.model);
  const rows = series
    .map((s) => ({ s, v: valueFor(day, by, s.key, topModels) }))
    .filter((r) => r.v > 0)
    .sort((a, b) => b.v - a.v);
  // Centred on the day, but pushed inside the chart at either edge so it is never cut off.
  const anchor = x < 0.22 ? 'translateX(0)' : x > 0.78 ? 'translateX(-100%)' : 'translateX(-50%)';
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute top-1 z-10 w-max min-w-[11rem] max-w-[16rem] rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 text-sm text-ink-200 shadow-lg"
      style={{ left: `${x * 100}%`, transform: anchor }}
    >
      <p className="font-semibold text-ink-100 tabular-nums">
        {day.day}: {formatInt(day.tokens)} tokens{estMark([day])}
      </p>
      {rows.length === 0 ? <p className="text-ink-300">Nothing used</p> : null}
      <ul className="mt-1 flex flex-col gap-0.5">
        {rows.map((r) => (
          <li key={r.s.key} className="flex items-center justify-between gap-3 tabular-nums">
            <span className="flex min-w-0 items-center gap-1.5">
              <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.s.colour }} />
              <span className="truncate">{r.s.label}</span>
            </span>
            <span>{formatInt(r.v)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The key: each series is a button with its colour, its name and its share. Pressing one singles it out and dims the rest. */
function Legend({ series, focus, onFocus, shares }: { series: Series[]; focus: string | null; onFocus: (key: string | null) => void; shares?: Array<{ tokens: string; share: number }> }) {
  return (
    <ul className="flex flex-wrap gap-x-1 gap-y-1 text-sm text-ink-200" aria-label="Key. Press a name to single it out.">
      {series.map((s, i) => {
        const on = focus === s.key;
        const row = shares?.[i];
        return (
          <li key={s.key}>
            <button
              type="button"
              aria-pressed={on}
              onClick={() => onFocus(on ? null : s.key)}
              className={`ui-target flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-opacity duration-150 hover:text-ink-100 ${focus && !on ? 'opacity-40' : 'opacity-100'} ${on ? 'bg-ink-700 text-ink-100' : ''}`}
            >
              <span aria-hidden className="inline-block h-3 w-3 shrink-0 rounded-sm" style={{ background: s.colour }} />
              <span>{s.label}</span>
              {row ? <span className="tabular-nums text-ink-300">{row.tokens} · {row.share}%</span> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Light lines at quarters of the largest value, with its figure written at the top, so the scale reads without a pointer. */
function Grid({ top, bottom, dark, peak }: { top: number; bottom: number; dark: boolean; peak: number }) {
  const ink = inkFor(dark);
  return (
    <g aria-hidden>
      {[0.25, 0.5, 0.75, 1].map((f) => {
        const y = bottom - (bottom - top) * f;
        return <line key={f} x1={0} x2={W} y1={y} y2={y} stroke={ink.rule} strokeOpacity={dark ? 0.6 : 0.9} strokeWidth={1} vectorEffect="non-scaling-stroke" />;
      })}
      <line x1={0} x2={W} y1={bottom} y2={bottom} stroke={ink.muted} strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <text x={6} y={top + 12} fontSize={13} fill={ink.muted} style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
        {formatShort(peak)}
      </text>
    </g>
  );
}

/** The axis under the plot: the first and last day of the drawn range. */
function DayAxis({ report }: { report: UsageReport }) {
  const first = report.days[0]?.day;
  const last = report.days[report.days.length - 1]?.day;
  return (
    <div aria-hidden className="flex justify-between text-[13px] tabular-nums text-ink-300">
      <span>{shortDay(first)}</span>
      <span>{shortDay(last)}</span>
    </div>
  );
}

/** The crosshair: one thin line down the picked day, from the top of the plot to its base. */
function Crosshair({ x, top, bottom, dark }: { x: number; top: number; bottom: number; dark: boolean }) {
  return <line x1={x} x2={x} y1={top} y2={bottom} stroke={inkFor(dark).text} strokeOpacity={0.55} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />;
}

/** Said once per chart: it covers the peak, the total, the bars and the figures in the key. */
const includes = (report: UsageReport) => (estimateOf(report.days) ? ' Includes estimates from text.' : '');

/** A plain-language line about what the picture shows, with the chart's own caption. */
function Caption({ text }: { text: string }) {
  return <figcaption className="text-sm text-ink-200">{text}</figcaption>;
}

export interface ChartProps {
  report: UsageReport;
  dark: boolean;
  chart: ChartStyle;
  height?: number;
  /** Index of the day chosen by a tap or the arrow keys, into `report.days`. */
  selected?: number | null;
  onSelect?: (index: number | null) => void;
}

/** Stacked bars by day. Each bar's top is rounded; the bars grow in one after another on entry. A tap chooses the day. */
export function DailyBars({ report, by, dark, chart, selected = null, onSelect, height = 180 }: ChartProps & { by: GroupBy }) {
  const series = useMemo(() => seriesFor(report, by, dark), [report, by, dark]);
  const topModels = useMemo(() => report.models.slice(0, TOP_MODELS).map((m) => m.model), [report.models]);
  const { hover, setHover, focus, setFocus, onKey, shown, reduced } = useChartState(report, selected, onSelect);
  const gid = useId().replace(/:/g, '');
  const max = Math.max(1, ...report.days.map((d) => d.tokens));
  const n = Math.max(1, report.days.length);
  const barW = W / n;
  const plotH = height - PLOT_TOP - PLOT_BOTTOM;
  const bottom = PLOT_TOP + plotH;
  const radius = Math.min(chart.barRadius + 1, barW / 3);
  const gap = barW * 0.22;
  const colW = Math.max(0.6, barW - gap);
  const picked = hover ?? selected;
  const pickedX = picked !== null ? (picked + 0.5) * barW : null;
  const indexAt = (clientX: number, rect: DOMRect) => Math.max(0, Math.min(n - 1, Math.floor(((clientX - rect.left) / rect.width) * n)));
  const total = report.days.reduce((s, d) => s + d.tokens, 0);

  return (
    <figure className="flex flex-col gap-2">
      <Caption text={`Tokens a day, by ${by === 'kind' ? 'kind of use' : by}. Peak ${formatShort(max)} in one day; ${formatShort(total)} in all. Tap a day for its breakdown.${includes(report)}`} />
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${height}`}
          role="img"
          tabIndex={0}
          aria-label={`Daily tokens by ${by}. Tap a day, or use the arrow keys, to read it below. The table has every figure.`}
          className="block w-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
          preserveAspectRatio="none"
          style={{ height }}
          onKeyDown={onKey}
          onPointerMove={(e) => setHover(indexAt(e.clientX, e.currentTarget.getBoundingClientRect()))}
          onPointerLeave={() => setHover(null)}
          onPointerDown={(e) => {
            const i = indexAt(e.clientX, e.currentTarget.getBoundingClientRect());
            onSelect?.(i);
          }}
        >
          <defs>
            {series.map((s) => (
              <linearGradient key={s.key} id={`${gid}-${s.key.replace(/[^a-z0-9]/gi, '')}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor={s.colour} stopOpacity={1} />
                <stop offset="1" stopColor={s.colour} stopOpacity={0.8} />
              </linearGradient>
            ))}
          </defs>
          <Grid top={PLOT_TOP} bottom={bottom} dark={dark} peak={max} />
          {report.days.map((d, i) => {
            const bh = (d.tokens / max) * plotH;
            let base = bottom;
            const x = i * barW + gap / 2;
            const segments = series.map((s) => ({ s, v: valueFor(d, by, s.key, topModels) })).filter((seg) => seg.v > 0 && d.tokens > 0);
            const topIndex = segments.length - 1;
            const delay = Math.min(600, i * 9);
            return (
              <g key={d.day} aria-hidden>
                {segments.map((seg, si) => {
                  const h = Math.max(0.6, (seg.v / d.tokens) * bh);
                  base -= h;
                  const dim = focus !== null && focus !== seg.s.key;
                  const fill = `url(#${gid}-${seg.s.key.replace(/[^a-z0-9]/gi, '')})`;
                  const common = {
                    fill,
                    opacity: dim ? 0.22 : 1,
                    style: {
                      transformBox: 'fill-box' as const,
                      transformOrigin: '50% 100%',
                      transform: shown ? 'scaleY(1)' : 'scaleY(0)',
                      transition: reduced ? undefined : `transform 420ms ${chart.barEase} ${delay}ms, opacity 180ms`,
                    },
                  };
                  if (si === topIndex && colW > radius * 2 && h > radius) {
                    const r = radius;
                    const path = `M${x},${base + h} L${x},${base + r} Q${x},${base} ${x + r},${base} L${x + colW - r},${base} Q${x + colW},${base} ${x + colW},${base + r} L${x + colW},${base + h} Z`;
                    return <path key={seg.s.key} d={path} {...common} />;
                  }
                  return <rect key={seg.s.key} x={x} y={base} width={colW} height={h} {...common} />;
                })}
              </g>
            );
          })}
          {selected !== null && selected < n ? <rect x={selected * barW + 1} y={PLOT_TOP} width={Math.max(1, barW - 2)} height={plotH} fill="none" stroke={inkFor(dark).text} strokeWidth={1.5} vectorEffect="non-scaling-stroke" aria-hidden /> : null}
          {pickedX !== null ? <Crosshair x={pickedX} top={PLOT_TOP} bottom={bottom} dark={dark} /> : null}
        </svg>
        {hover !== null ? <ReadOut report={report} series={series} by={by} picked={hover} x={(hover + 0.5) / n} /> : null}
      </div>
      <DayAxis report={report} />
      <Legend series={series} focus={focus} onFocus={setFocus} />
    </figure>
  );
}

/** Lines by model: each model's tokens a day, with a soft area beneath, round joins, and the crosshair that reads every model at once. */
export function ModelLines({ report, dark, chart, selected = null, onSelect, height = 180 }: ChartProps) {
  const series = useMemo(() => seriesFor(report, 'model', dark), [report, dark]);
  const { hover, setHover, focus, setFocus, onKey, shown, reduced } = useChartState(report, selected, onSelect);
  const gid = useId().replace(/:/g, '');
  const n = Math.max(1, report.days.length);
  const plotTop = PLOT_TOP + 6;
  const plotH = height - plotTop - PLOT_BOTTOM;
  const bottom = plotTop + plotH;
  const topModels = report.models.slice(0, TOP_MODELS).map((m) => m.model);
  const perDay = report.days.map((d) => series.map((s) => valueFor(d, 'model', s.key, topModels)));
  const max = Math.max(1, ...perDay.flat());
  const x = (i: number) => (n > 1 ? (i / (n - 1)) * W : W / 2);
  const y = (v: number) => plotTop + plotH - (v / max) * plotH;
  const totals = series.map((_, si) => perDay.reduce((s, row) => s + (row[si] ?? 0), 0));
  const shares = shareRound(totals);
  const picked = hover ?? selected;
  const pickedX = picked !== null ? x(picked) : null;
  const indexAt = (clientX: number, rect: DOMRect) => Math.max(0, Math.min(n - 1, Math.round(((clientX - rect.left) / rect.width) * (n - 1))));

  return (
    <figure className="flex flex-col gap-2">
      <Caption text={`Tokens a day, by model. Peak ${formatShort(max)} in one day. Tap a day for its breakdown.${includes(report)}`} />
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${height}`}
          role="img"
          tabIndex={0}
          aria-label="Daily tokens by model. Tap a day, or use the arrow keys, to read it below. The table has every figure."
          className="block w-full overflow-visible rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
          preserveAspectRatio="none"
          style={{ height }}
          onKeyDown={onKey}
          onPointerMove={(e) => setHover(indexAt(e.clientX, e.currentTarget.getBoundingClientRect()))}
          onPointerLeave={() => setHover(null)}
          onPointerDown={(e) => onSelect?.(indexAt(e.clientX, e.currentTarget.getBoundingClientRect()))}
        >
          <defs>
            {series.map((s) => (
              <linearGradient key={s.key} id={`${gid}-area-${s.key.replace(/[^a-z0-9]/gi, '')}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor={s.colour} stopOpacity={dark ? 0.3 : 0.2} />
                <stop offset="1" stopColor={s.colour} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          <Grid top={plotTop} bottom={bottom} dark={dark} peak={max} />
          {series.map((s, si) => {
            const pts = perDay.map((row, i) => [x(i), y(row[si] ?? 0)] as const);
            const d = pts.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px.toFixed(2)},${py.toFixed(2)}`).join(' ');
            const area = pts.length ? `${d} L${x(pts.length - 1).toFixed(2)},${bottom} L${x(0).toFixed(2)},${bottom} Z` : '';
            const dim = focus !== null && focus !== s.key;
            const delay = 120 * si;
            const motion = reduced ? undefined : `stroke-dashoffset 900ms ease-out ${delay}ms, opacity 180ms`;
            return (
              <g key={s.key} aria-hidden opacity={dim ? 0.2 : 1} style={{ transition: 'opacity 180ms' }}>
                <path d={area} fill={`url(#${gid}-area-${s.key.replace(/[^a-z0-9]/gi, '')})`} opacity={shown ? 1 : 0} style={{ transition: reduced ? undefined : `opacity 700ms ${delay}ms` }} />
                <path
                  d={d}
                  pathLength={1}
                  fill="none"
                  stroke={s.colour}
                  strokeWidth={2.5}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  strokeDasharray={chart.lineDash.length ? chart.lineDash.join(' ') : '1 1'}
                  strokeDashoffset={shown ? 0 : 1}
                  style={{ transition: motion, filter: chart.lineGlow && dark ? `drop-shadow(0 0 3px ${s.colour})` : undefined }}
                />
                {pickedX !== null && picked !== null ? (
                  <circle cx={pickedX} cy={y(perDay[picked]?.[si] ?? 0)} r={5} fill={shade(s.colour, dark ? 0.2 : 0)} stroke={dark ? '#0b0e18' : '#ffffff'} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                ) : null}
              </g>
            );
          })}
          {pickedX !== null ? <Crosshair x={pickedX} top={plotTop} bottom={bottom} dark={dark} /> : null}
        </svg>
        {hover !== null ? <ReadOut report={report} series={series} by="model" picked={hover} x={n > 1 ? hover / (n - 1) : 0.5} /> : null}
      </div>
      <DayAxis report={report} />
      <Legend series={series} focus={focus} onFocus={setFocus} shares={series.map((_, si) => ({ tokens: formatShort(totals[si] ?? 0), share: shares[si] ?? 0 }))} />
    </figure>
  );
}
