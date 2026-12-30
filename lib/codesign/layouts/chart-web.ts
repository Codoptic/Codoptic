/**
 * Charts with axes for the dashboard family: round numbers on the value axis, labels on the category axis that never touch,
 * units on every tick, a legend when there are two series or more, and series told apart by line style and marker as well
 * as by colour, so no reading depends on red and green. Axes and labels are HTML words; the plot is one SVG.
 */
import { colour, el, group, px, words } from './build';
import type { ChartData, SizeSpec, Theme } from './types';
import type { DesignElement } from '../types';
import { SCALES } from './scale';

/** A value axis with round steps (1, 2, 2.5 or 5 times a power of ten) and a top that covers the largest value. */
export function niceScale(max: number, count = 4): { top: number; ticks: number[] } {
  const raw = Math.max(max, 1) / count;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? pow * 10;
  const top = Math.ceil(max / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { top, ticks };
}

/** A tick's words: the unit as a prefix when it is one character ($, £), as a suffix for %, or after a space otherwise. */
export function tickLabel(v: number, unit?: string): string {
  const n = String(Math.round(v * 100) / 100);
  if (!unit) return n;
  if (unit.length === 1 && unit !== '%') return `${unit}${n}`;
  return unit === '%' ? `${n}%` : `${n} ${unit}`;
}

/** How many category labels fit under the plot without touching, and which indexes to show. */
export function labelIndexes(labels: string[], width: number, charPx = 8): number[] {
  const longest = Math.max(1, ...labels.map((l) => l.length));
  const perLabel = longest * charPx + 16;
  const k = Math.max(1, Math.ceil((labels.length * perLabel) / Math.max(1, width)));
  return labels.map((_, i) => i).filter((i) => i % k === 0);
}

export interface TrendOpts {
  width: number;
  height: number;
  id?: string;
  /** Set on a bar chart's value labels above each bar. */
  valueLabels?: boolean;
  /** Fill the panel it sits in: the plot stretches to the panel's width and height, with no markers, so it never distorts. */
  fill?: boolean;
}

/** A line or bar chart with axes, labels, units and a legend when there are two series. */
export function trendChart(id: string, data: ChartData, theme: Theme, size: SizeSpec, o: TrendOpts): DesignElement {
  const scale = SCALES[size.scale];
  const series = data.series && data.series.length ? data.series : [{ name: data.unit ?? 'Value', values: data.values }];
  const all = series.flatMap((s) => s.values);
  const { top, ticks } = niceScale(Math.max(...all, 1));
  const W = o.width;
  const H = o.height;
  const axisW = 72;
  const y = (v: number) => H - (v / top) * H;
  const yAxis = group(`${id}-y`, { display: 'flex', 'flex-direction': 'column-reverse', 'justify-content': 'space-between', height: px(H), width: px(axisW), 'align-items': 'flex-end', 'padding-right': px(10), 'box-sizing': 'border-box' },
    ticks.map((t, i) => words(`${id}-tick-${i}`, 'small', tickLabel(t, data.unit), theme, scale, 0, { colour: colour('muted'), align: 'right' })));
  const grid = ticks.map((t, i) => el(`${id}-grid-${i}`, 'line', { stroke: colour('line'), 'stroke-width': '1' }, [], { x1: '0', x2: String(W), y1: String(y(t)), y2: String(y(t)) }));
  const plot: DesignElement[] = [...grid];
  if (data.kind === 'bars') {
    const slot = W / data.values.length;
    data.values.forEach((v, i) => {
      const h = (v / top) * H;
      plot.push(el(`${id}-bar-${i}`, 'rect', { fill: colour('chart-1') }, [], { x: String(i * slot + slot * 0.2), y: String(H - h), width: String(slot * 0.6), height: String(h), rx: '3' }));
    });
  } else {
    series.forEach((s, si) => {
      const xs = s.values.map((_, i) => (s.values.length === 1 ? W / 2 : (i * W) / (s.values.length - 1)));
      const pts = s.values.map((v, i) => `${xs[i]!.toFixed(1)},${y(v).toFixed(1)}`).join(' ');
      const solid = si === 0;
      plot.push(el(`${id}-line-${si}`, 'polyline', {
        fill: 'none', stroke: solid ? colour('chart-1') : colour('muted'), 'stroke-width': px(theme.weight.heavy / 2 + 1), 
        ...(solid ? {} : { 'stroke-dasharray': '10 7' }),
      }, [], { points: pts }));
      s.values.forEach((v, i) => {
        plot.push(el(`${id}-mark-${si}-${i}`, 'circle', solid ? { fill: colour('chart-1') } : { fill: colour('paper'), stroke: colour('muted'), 'stroke-width': '2' }, [], {
          cx: xs[i]!.toFixed(1), cy: y(v).toFixed(1), r: solid ? '5' : '5',
        }));
      });
    });
  }
  const svg = o.fill
    ? el(`${id}-plot`, 'svg', { width: '100%', height: px(H), overflow: 'visible', 'flex-shrink': '0' }, plot.filter((p) => !p.tag || p.tag !== 'circle'), { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' })
    : el(`${id}-plot`, 'svg', { width: px(W), height: px(H), overflow: 'visible', 'flex-shrink': '0' }, plot, { viewBox: `0 0 ${W} ${H}` });
  const shown = labelIndexes(data.labels, W);
  const xLabels = group(`${id}-x`, { display: 'flex', 'flex-direction': 'row', width: o.fill ? '100%' : px(W), 'justify-content': 'space-between', gap: px(8) },
    data.labels.map((l, i) => words(`${id}-x-${i}`, 'small', shown.includes(i) ? l : '', theme, scale, 0, { colour: colour('muted'), align: 'center' })).map((w) => ({ ...w, style: { ...w.style, flex: '1 1 0', 'min-width': '0', 'white-space': 'nowrap' } })));
  const legend = series.length >= 2 ? group(`${id}-legend`, { display: 'flex', 'flex-direction': 'row', 'flex-wrap': 'wrap', gap: px(24), 'align-items': 'center' },
    series.map((s, si) => group(`${id}-key-${si}`, { display: 'flex', 'flex-direction': 'row', gap: px(10), 'align-items': 'center' }, [
      el(`${id}-swatch-${si}`, 'div', {
        width: px(34), height: px(0), 'border-top': `${si === 0 ? 4 : 3}px ${si === 0 ? 'solid' : 'dashed'} ${si === 0 ? colour('chart-1') : colour('muted')}`, 'flex-shrink': '0',
      }),
      words(`${id}-series-${si}`, 'small', s.name, theme, scale, 0, { colour: colour('ink') }),
    ]))) : undefined;
  const plotCol = group(`${id}-plot-col`, { display: 'flex', 'flex-direction': 'column', gap: px(10), flex: '1 1 0', 'min-width': '0' }, [svg, xLabels]);
  // Fill mode: the x labels share the panel's width, so they never run past its edge.
  const heading = data.title ? words(`${id}-title`, 'label', data.title, theme, scale, 0, { colour: colour('ink'), weight: 600 }) : undefined;
  if (o.fill) return group(id, { display: 'flex', 'flex-direction': 'column', gap: px(14), 'min-width': '0' }, [
    heading, legend,
    group(`${id}-body`, { display: 'flex', 'flex-direction': 'row', 'align-items': 'stretch' }, [yAxis, plotCol]),
  ])!;
  return group(id, { display: 'flex', 'flex-direction': 'column', gap: px(16), width: px(W + axisW), 'max-width': '100%' }, [
    heading,
    legend,
    group(`${id}-body`, { display: 'flex', 'flex-direction': 'row', 'align-items': 'flex-start' }, [yAxis, plotCol]),
  ])!;
}
