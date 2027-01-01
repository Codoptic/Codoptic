/**
 * Charts on a board: bars, a line or a donut, drawn from numbers by the layouts' own chart code, and kept as numbers on the
 * element so the grid can be read and typed into. Pure, so the rules are tested without a browser.
 */
import { trendChart } from '@/lib/codesign/layouts/chart-web';
import { el, group, px, words, colour } from '@/lib/codesign/layouts/build';
import { SCALES, SIZES } from '@/lib/codesign/layouts/scale';
import { THEMES } from '@/lib/codesign/layouts/themes';
import type { ChartData } from '@/lib/codesign/layouts/types';
import type { DesignElement } from '@/lib/codesign/types';

export type ChartKind = 'bars' | 'line' | 'donut';
export interface ChartSpec {
  kind: ChartKind;
  labels: string[];
  values: number[];
}

/** The most points a chart holds: more would not read at this size. */
export const MAX_POINTS = 12;
const KINDS: ChartKind[] = ['bars', 'line', 'donut'];

/** A number typed into a grid cell, or null when it is not one. */
export function parseValue(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Sample numbers for a new chart of a kind, so it shows something at once. */
export function sampleChart(kind: ChartKind): ChartSpec {
  return { kind, labels: ['Jan', 'Feb', 'Mar', 'Apr'], values: [12, 18, 9, 22] };
}

const ATTR = 'data-chart';

/** The chart's numbers from the element, or null when the element is not a chart or its numbers are damaged. */
export function chartSpecOf(element: Pick<DesignElement, 'attrs'>): ChartSpec | null {
  const raw = element.attrs?.[ATTR];
  if (!raw) return null;
  try {
    const body = JSON.parse(raw) as Partial<ChartSpec>;
    if (!body || !KINDS.includes(body.kind as ChartKind)) return null;
    if (!Array.isArray(body.labels) || !Array.isArray(body.values)) return null;
    if (body.labels.length !== body.values.length || body.values.length === 0 || body.values.length > MAX_POINTS) return null;
    if (!body.values.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
    return { kind: body.kind as ChartKind, labels: body.labels.map(String), values: body.values };
  } catch {
    return null;
  }
}

const THEME = THEMES[0]!;
const SIZE = SIZES.web;
const W = 360;
const H = 200;

/** A donut: one arc per value, in the chart colours in turn, drawn as arc paths. Its labels and values sit beside it. */
function donut(id: string, spec: ChartSpec): DesignElement {
  const scale = SCALES[SIZE.scale];
  const total = spec.values.reduce((sum, v) => sum + Math.max(0, v), 0);
  const r = 70;
  const point = (deg: number) => ({ x: 100 + r * Math.sin((deg * Math.PI) / 180), y: 100 - r * Math.cos((deg * Math.PI) / 180) });
  let start = 0;
  const arcs: DesignElement[] = [];
  spec.values.forEach((v, i) => {
    const span = total > 0 ? (Math.max(0, v) / total) * 360 : 0;
    if (span <= 0) return;
    const stroke = { fill: 'none', stroke: colour(`chart-${(i % 6) + 1}`), 'stroke-width': '28' };
    if (span >= 359.99) {
      arcs.push(el(`${id}-arc-${i}`, 'circle', stroke, [], { cx: '100', cy: '100', r: String(r) }));
    } else {
      const a = point(start);
      const b = point(start + span);
      arcs.push(el(`${id}-arc-${i}`, 'path', stroke, [], { d: `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} A ${r} ${r} 0 ${span > 180 ? 1 : 0} 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}` }));
    }
    start += span;
  });
  const ring = el(`${id}-ring`, 'svg', { width: px(200), height: px(200), 'flex-shrink': '0' }, arcs, { viewBox: '0 0 200 200' });
  const legend = group(`${id}-legend`, { display: 'flex', 'flex-direction': 'column', gap: px(6) },
    spec.labels.map((label, i) => words(`${id}-key-${i}`, 'small', `${label}: ${spec.values[i]}`, THEME, scale, 0, { colour: colour('ink') })));
  return group(`${id}-body`, { display: 'flex', 'flex-direction': 'row', gap: px(20), 'align-items': 'center' }, [ring, legend])!;
}

/** The drawn chart for a spec: the layouts' bar and line chart, or a donut. */
function drawn(id: string, spec: ChartSpec): DesignElement {
  if (spec.kind === 'donut') return donut(id, spec);
  const data: ChartData = { kind: spec.kind, labels: spec.labels, values: spec.values };
  return trendChart(id, data, THEME, SIZE, { width: W, height: H });
}

/**
 * A design that has no chart colours (a new one, say) still shows the chart: each colour the drawing uses falls back to a token
 * the design does have. The design's own values win wherever it sets them.
 */
/** What each chart colour falls back to, in turn, when the design has none: its accents, then its ink and rules. */
const CHART_FALLBACK = ['--colour-accent', '--colour-accent-2', '--colour-muted', '--colour-ink', '--colour-line', '--colour-accent'];
function withFallbacks(value: string): string {
  return value
    .replace(/var\(--colour-chart-(\d+)\)/g, (_m, n: string) => `var(--colour-chart-${n}, var(${CHART_FALLBACK[(Number(n) - 1) % CHART_FALLBACK.length]}))`)
    .replace(/var\(--colour-muted\)/g, 'var(--colour-muted, var(--colour-ink))')
    .replace(/var\(--colour-line\)/g, 'var(--colour-line, var(--colour-muted))');
}
function fallbacks(el: DesignElement): DesignElement {
  const style = Object.fromEntries(Object.entries(el.style).map(([k, v]) => [k, withFallbacks(v)]));
  return { ...el, style, children: el.children.map((c) => ('tag' in c ? fallbacks(c) : c)) };
}

/** The width a chart is drawn at before it is scaled to its board. */
export const CHART_DRAWN_WIDTH = 432;

/** How much bigger than its drawn size a chart on a board is: its own width says so, and a chart with none is at its drawn size. */
export function chartScaleOf(element: Pick<DesignElement, 'style'>): number {
  const width = parseFloat(element.style.width ?? '');
  return Number.isFinite(width) && width > 0 ? width / CHART_DRAWN_WIDTH : 1;
}

/** The smallest label a chart shows, in px, so a chart on a small phone board still reads. */
export const CHART_MIN_LABEL_PX = 12;

/** Every length in pixels made `k` times as big. Inside an svg the view box does it, so only the svg's own box is changed. */
function scaled(node: DesignElement, k: number): DesignElement {
  const style = Object.fromEntries(Object.entries(node.style).map(([name, value]) => {
    const next = value.replace(/(-?\d+(?:\.\d+)?)px/g, (_m, n: string) => px(Math.round(Number(n) * k * 100) / 100));
    if (name === 'font-size' && parseFloat(next) < CHART_MIN_LABEL_PX) return [name, px(CHART_MIN_LABEL_PX)];
    return [name, next];
  }));
  return { ...node, style, children: node.tag === 'svg' ? node.children : node.children.map((c) => ('tag' in c ? scaled(c, k) : c)) };
}

/** A chart element at `at`: its drawing, `scale` times its drawn size, with its numbers kept on it. */
export function chartElement(id: string, spec: ChartSpec, at: { x: number; y: number }, scale = 1): DesignElement {
  return {
    id,
    tag: 'div',
    style: { position: 'absolute', left: `${Math.round(at.x)}px`, top: `${Math.round(at.y)}px`, width: `${Math.round(CHART_DRAWN_WIDTH * scale)}px`, 'max-width': '100%' },
    attrs: { [ATTR]: JSON.stringify(spec) },
    children: [scaled(fallbacks(drawn(`${id}-c`, spec)), scale)],
  };
}
