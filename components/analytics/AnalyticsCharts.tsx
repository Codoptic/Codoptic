'use client';

import { useMemo } from 'react';
import type { UsageReport } from '@/lib/analytics/types';
import { USAGE_KINDS } from '@/lib/analytics/types';
import { formatShort, shareRound } from './grid';
import { kindHue, modelHue, inkFor } from './palette';
import type { ChartStyle } from './themes';

export type GroupBy = 'kind' | 'model' | 'agent';

/** One series in a stacked bar or a line: its name, the word shown for it, and its colour. */
interface Series {
  key: string;
  label: string;
  colour: string;
}

const OTHER = 'Other';
const TOP_MODELS = 5;

/** The series for a grouping. Models beyond the top five are grouped as "Other", so a line chart never has more than six lines. */
export function seriesFor(report: UsageReport, by: GroupBy, dark: boolean): Series[] {
  if (by === 'kind') {
    return USAGE_KINDS.filter((k) => report.days.some((d) => (d.byKind[k] ?? 0) > 0)).map((k) => ({ key: k, label: k, colour: kindHue(k, dark) }));
  }
  if (by === 'agent') {
    return report.agents.map((a, i) => ({ key: a.agent, label: a.agent, colour: modelHue(i, dark) }));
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

/** Daily stacked bars, one column per day. Height is the day's tokens against the busiest day; the bar's shape and motion come from the theme. */
export function DailyBars({ report, by, dark, chart, height = 180 }: { report: UsageReport; by: GroupBy; dark: boolean; chart: ChartStyle; height?: number }) {
  const series = useMemo(() => seriesFor(report, by, dark), [report, by, dark]);
  const topModels = useMemo(() => report.models.slice(0, TOP_MODELS).map((m) => m.model), [report.models]);
  const ink = inkFor(dark);
  const max = Math.max(1, ...report.days.map((d) => d.tokens));
  const n = Math.max(1, report.days.length);
  const W = 1000;
  const barW = W / n;
  const plotTop = 8;
  const plotH = height - 26;
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-sm text-ink-300">Tokens a day, by {by === 'kind' ? 'kind of use' : by}</figcaption>
      <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={`Daily tokens by ${by}. The table has every figure.`} className="w-full" preserveAspectRatio="none" style={{ height }}>
        <line x1={0} x2={W} y1={plotTop + plotH} y2={plotTop + plotH} stroke={ink.rule} strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {report.days.map((d, i) => {
          let base = plotTop + plotH;
          const total = d.tokens;
          const bh = (total / max) * plotH;
          return (
            <g key={d.day} transform={`translate(${i * barW},0)`}>
              {series.map((s) => {
                const v = valueFor(d, by, s.key, topModels);
                if (v <= 0 || total <= 0) return null;
                const h = (v / total) * bh;
                base -= h;
                return (
                  <rect
                    key={s.key}
                    x={barW * 0.15}
                    y={base}
                    width={Math.max(0.5, barW * 0.7)}
                    height={Math.max(0.5, h)}
                    rx={Math.min(chart.barRadius, barW / 3)}
                    fill={s.colour}
                    style={{ transition: `y 600ms ${chart.barEase}, height 600ms ${chart.barEase}` }}
                  />
                );
              })}
            </g>
          );
        })}
      </svg>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-300" aria-label="Key">
        {series.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: s.colour }} />
            {s.label}
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** Lines by model: each model's tokens on each day. Each line is named at its end; a dash pattern from the theme tells them apart too. */
export function ModelLines({ report, dark, chart, height = 180 }: { report: UsageReport; dark: boolean; chart: ChartStyle; height?: number }) {
  const series = useMemo(() => seriesFor(report, 'model', dark), [report, dark]);
  const ink = inkFor(dark);
  const n = Math.max(1, report.days.length);
  const W = 1000;
  const plotTop = 16;
  const plotH = height - 30;
  const topModels = report.models.slice(0, TOP_MODELS).map((m) => m.model);
  const perDay = report.days.map((d) => series.map((s) => valueFor(d, 'model', s.key, topModels)));
  const max = Math.max(1, ...perDay.flat());
  const x = (i: number) => (n > 1 ? (i / (n - 1)) * W : W / 2);
  const y = (v: number) => plotTop + plotH - (v / max) * plotH;
  const totals = series.map((_, si) => perDay.reduce((s, row) => s + (row[si] ?? 0), 0));
  const shares = shareRound(totals);
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-sm text-ink-300">Tokens a day, by model</figcaption>
      <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label="Daily tokens by model. The table has every figure." className="w-full overflow-visible" preserveAspectRatio="none" style={{ height }}>
        <line x1={0} x2={W} y1={plotTop + plotH} y2={plotTop + plotH} stroke={ink.rule} strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {series.map((s, si) => {
          const pts = perDay.map((row, i) => `${x(i)},${y(row[si] ?? 0)}`).join(' ');
          return (
            <polyline
              key={s.key}
              points={pts}
              fill="none"
              stroke={s.colour}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              strokeDasharray={chart.lineDash.length ? chart.lineDash.join(' ') : undefined}
              style={chart.lineGlow && dark ? { filter: `drop-shadow(0 0 3px ${s.colour})` } : undefined}
            />
          );
        })}
      </svg>
      <ul className="flex flex-col gap-1 text-sm text-ink-300">
        {series.map((s, si) => (
          <li key={s.key} className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1.5">
              <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: s.colour }} />
              <span className="truncate">{s.label}</span>
            </span>
            <span className="shrink-0 tabular-nums">
              {formatShort(totals[si] ?? 0)} · {shares[si] ?? 0}%
            </span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
