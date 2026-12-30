/**
 * Element helpers for layouts. Every helper returns the design's own elements (types.ts). A group with no children returns
 * nothing, so an empty optional slot closes up: its parent simply has one child fewer and flex spacing does the rest.
 * Colours and fonts are tokens (var(--colour-ink)), so a person can change a theme in one place.
 */
import type { ChartSpec, DesignElement, DesignNode, ElementTag } from '../types';
import { roleAt, SCALES } from './scale';
import type {
  BuildCtx, ChartData, ChartOpts, FigureData, FigureOpts, Content, Layout, PictureData, PictureOpts, Role, RoleStyle,
  SizeSpec, TableData, TableOpts, TextOpts, Theme,
} from './types';

export type Style = Record<string, string>;

export const px = (n: number): string => `${Math.round(n * 100) / 100}px`;
export const token = (name: string): string => `var(--${name})`;
export const colour = (name: string): string => token(`colour-${name}`);

/** A plain element. `attrs` only holds names the allow-list knows. */
export function el(id: string, tag: ElementTag, style: Style, children: DesignNode[] = [], attrs?: Record<string, string>): DesignElement {
  return attrs ? { id, tag, style, children, attrs } : { id, tag, style, children };
}

/** A container. Nothing in it means nothing at all: the empty group is dropped and its siblings close up. */
export function group(
  id: string,
  style: Style,
  kids: Array<DesignElement | undefined | false | null>,
  o: { tag?: ElementTag; keep?: boolean } = {},
): DesignElement | undefined {
  const children = kids.filter((k): k is DesignElement => Boolean(k));
  if (children.length === 0 && !o.keep) return undefined;
  return el(id, o.tag ?? 'div', style, children);
}

export function stack(gap: number, extra: Style = {}): Style {
  return { display: 'flex', 'flex-direction': 'column', gap: px(gap), ...extra };
}
export function row(gap: number, extra: Style = {}): Style {
  return { display: 'flex', 'flex-direction': 'row', gap: px(gap), ...extra };
}
export function grid(columns: string, gap: number, extra: Style = {}): Style {
  return { display: 'grid', 'grid-template-columns': columns, gap: px(gap), ...extra };
}

/** A straight rule or a swatch: a box with one side set. Decorative, so it needs no words. */
export function rule(id: string, o: { horizontal?: boolean; length?: string; thickness: number; colour?: string }): DesignElement {
  const h = o.horizontal ?? true;
  return el(id, 'div', {
    background: o.colour ?? colour('ink'),
    width: h ? (o.length ?? '100%') : px(o.thickness),
    height: h ? px(o.thickness) : (o.length ?? '100%'),
    'flex-shrink': '0',
  });
}

/** A block of colour with no words. Used where a layout needs a field of colour, never as a stand-in for a picture. */
export function field(id: string, style: Style, colourName = 'surface'): DesignElement {
  return el(id, 'div', { background: colour(colourName), 'flex-shrink': '0', ...style });
}

const DISPLAY_ROLES: ReadonlySet<Role> = new Set(['hero', 'title', 'heading', 'figure', 'quote']);

const ROLE_TAG: Record<Role, ElementTag> = {
  hero: 'h1', title: 'h1', heading: 'h2', lead: 'p', body: 'p', small: 'p', label: 'p', figure: 'p', quote: 'blockquote',
};

/** The style of words in a role: the family's size, the theme's face and weight, and the tokens for colour. */
export function textStyle(theme: Theme, rs: RoleStyle, o: TextOpts = {}): Style {
  const display = rs.face === 'display';
  const face = display ? theme.face.display : theme.face.body;
  const style: Style = {
    'font-family': token(display ? 'font-display' : 'font-sans'),
    'font-size': px(rs.size),
    // Body faces need about 1.32 of the size for the font's own ascent and descent, or the checker reads the line as clipped.
    'line-height': String(display ? Math.max(rs.line, 1.12) : Math.max(rs.line, 1.32)),
    'font-weight': String(rs.weight ?? face.weight),
    'letter-spacing': `${rs.tracking ?? face.tracking}em`,
    color: o.colour ?? colour('ink'),
    'text-align': o.align ?? 'left',
    margin: '0',
    'overflow-wrap': 'break-word',
  };
  if (rs.caps) style['text-transform'] = 'uppercase';
  if (o.weight !== undefined) style['font-weight'] = String(o.weight);
  return { ...style, ...(o.extra ?? {}) };
}

/** Words in one role, at a step down the scale. */
export function words(id: string, role: Role, value: string, theme: Theme, scale: Record<Role, RoleStyle>, step = 0, o: TextOpts = {}): DesignElement {
  const rs = roleAt(scale, role, step);
  const tag = (o.tag as ElementTag | undefined) ?? ROLE_TAG[role];
  const style = textStyle(theme, rs, o);
  // Each line of a value that has line breaks stays on its own line; the words are not joined.
  if (value.includes('\n')) style['white-space'] = 'pre-line';
  // A headline keeps its last two words together, so a line never ends on one word alone. Only the space between them changes.
  // Not in Charter: its non-breaking space is twice as wide as its space and reads as a double one. Balanced wrapping covers it.
  const tied = role === 'hero' && !/charter/iu.test(theme.fonts.display) ? value.replace(/ (\S+)$/, '\u00a0$1') : value;
  // Display roles are drawn tighter than the font's own height. Padding keeps each box as tall as its glyphs, so nothing reads as cut off.
  if (DISPLAY_ROLES.has(role)) {
    style.padding = '0.16em 0';
    style['text-wrap'] = 'balance';
  }
  // A headline breaks only at spaces. A word too long for its line makes the type step down, so no word is ever split.
  if (role === 'hero') style['overflow-wrap'] = 'normal';
  return el(id, tag, style, [{ text: tied }]);
}

/** The numbers behind a chart, with the colours its series use, so the export can write the same chart as PowerPoint's own. */
function chartSpec(kind: ChartSpec['kind'], data: ChartData, colours: string[]): ChartSpec {
  return { kind, labels: data.labels, series: data.series?.length ? data.series : [{ name: data.unit ?? 'Value', values: data.values }], unit: data.unit, colours };
}

/** Bars drawn from numbers: one column per value, each bar's height in proportion to the largest. */
export function barChart(id: string, data: ChartData, theme: Theme, size: SizeSpec, o: ChartOpts): DesignElement {
  const max = Math.max(...data.values, 1);
  const barMax = o.height;
  const fills = o.colours ?? [colour('chart-1')];
  const columns = data.values.map((v, i) => {
    const h = Math.max(2, Math.round((v / max) * barMax));
    return el(`${id}-col-${i}`, 'div', {
      display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-end', 'align-items': 'center',
      gap: px(8), flex: '1 1 0', 'min-width': '0', height: px(barMax + 52),
    }, [
      words(`${id}-value-${i}`, 'small', `${formatValue(v, data.unit)}`, theme, SCALES[size.scale], 0, { colour: colour('ink'), align: 'center', weight: 600 }),
      el(`${id}-bar-${i}`, 'div', { width: '62%', height: px(h), background: fills[i % fills.length] ?? fills[0]!, 'border-radius': `${theme.radius.sm}px ${theme.radius.sm}px 0 0`, 'flex-shrink': '0' }),
      words(`${id}-label-${i}`, 'small', data.labels[i] ?? '', theme, SCALES[size.scale], 0, { colour: colour('muted'), align: 'center' }),
    ]);
  });
  return { ...el(id, 'div', { display: 'flex', 'flex-direction': 'row', 'align-items': 'flex-end', gap: px(o.width * 0.03), width: px(o.width), 'max-width': '100%', ...(o.extra ?? {}) }, columns), chart: chartSpec('bars', data, fills) };
}

/** Connected points on a line, drawn in SVG from the numbers. */
export function lineChart(id: string, data: ChartData, theme: Theme, size: SizeSpec, o: ChartOpts): DesignElement {
  const w = o.width;
  const h = o.height;
  const max = Math.max(...data.values, 1);
  const pad = 14;
  const xs = data.values.map((_, i) => (data.values.length === 1 ? w / 2 : pad + (i * (w - pad * 2)) / (data.values.length - 1)));
  const ys = data.values.map((v) => h - pad - (v / max) * (h - pad * 2));
  const points = xs.map((x, i) => `${Math.round(x)},${Math.round(ys[i]!)}`).join(' ');
  const stroke = o.colours?.[0] ?? colour('chart-1');
  const svg = el(`${id}-svg`, 'svg', { width: px(w), height: px(h), 'max-width': '100%', overflow: 'visible' }, [
    el(`${id}-line`, 'polyline', { fill: 'none', stroke, 'stroke-width': px(theme.weight.heavy / 2), 'stroke-linejoin': 'round' }, [], { points }),
    ...xs.map((x, i) => el(`${id}-dot-${i}`, 'circle', { fill: stroke }, [], { cx: String(Math.round(x)), cy: String(Math.round(ys[i]!)), r: String(theme.weight.heavy) })),
  ], { viewBox: `0 0 ${w} ${h}` });
  return { ...group(id, stack(12, { width: px(w), 'max-width': '100%', ...(o.extra ?? {}) }), [svg, labelRow(id, data, theme, size, w)], { keep: true })!, chart: chartSpec('line', data, [stroke]) };
}

function labelRow(id: string, data: ChartData, theme: Theme, size: SizeSpec, w: number): DesignElement {
  return el(`${id}-labels`, 'div', { display: 'flex', 'flex-direction': 'row', 'justify-content': 'space-between', width: px(w), gap: px(8) },
    data.labels.map((l, i) => words(`${id}-label-${i}`, 'small', l, theme, SCALES[size.scale], 0, { colour: colour('muted') })));
}

/** A ring split into arcs from the numbers, with each part's share written as a legend. */
export function donutChart(id: string, data: ChartData, theme: Theme, size: SizeSpec, o: ChartOpts): DesignElement {
  const total = data.values.reduce((s, v) => s + v, 0) || 1;
  const r = o.width / 2 - theme.weight.heavy * 2;
  const cx = o.width / 2;
  const cy = o.width / 2;
  const fills = o.colours ?? [colour('chart-1')];
  let angle = -Math.PI / 2;
  const arcs = data.values.map((v, i) => {
    const sweep = (v / total) * Math.PI * 2;
    const a0 = angle;
    const a1 = angle + sweep;
    angle = a1;
    const large = sweep > Math.PI ? 1 : 0;
    const p = (a: number) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
    return el(`${id}-arc-${i}`, 'path', { fill: 'none', stroke: fills[i % fills.length] ?? fills[0]!, 'stroke-width': px(theme.weight.heavy * 4) }, [], { d: `M ${p(a0)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${large} 1 ${p(a1)}` });
  });
  const ring = el(`${id}-svg`, 'svg', { width: px(o.width), height: px(o.width), 'max-width': '100%' }, arcs, { viewBox: `0 0 ${o.width} ${o.width}` });
  const legend = el(`${id}-legend`, 'div', stack(8, { 'min-width': '0' }), data.labels.map((l, i) => el(`${id}-item-${i}`, 'div', row(10, { 'align-items': 'center' }), [
    el(`${id}-key-${i}`, 'div', { width: px(12), height: px(12), background: fills[i % fills.length] ?? fills[0]!, 'border-radius': px(2), 'flex-shrink': '0' }),
    words(`${id}-legend-${i}`, 'small', `${l}: ${formatValue(data.values[i]!, data.unit)} (${Math.round((data.values[i]! / total) * 100)}%)`, theme, SCALES[size.scale], 0, { colour: colour('ink') }),
  ])));
  return { ...el(id, 'div', { display: 'flex', 'flex-direction': 'row', gap: px(o.width * 0.08), 'align-items': 'center', ...(o.extra ?? {}) }, [ring, legend]), chart: chartSpec('donut', data, fills) };
}

export function formatValue(v: number, unit?: string): string {
  const n = Number.isInteger(v) ? String(v) : String(Math.round(v * 10) / 10);
  if (!unit) return n;
  return unit === '%' ? `${n}%` : unit.length === 1 ? `${unit}${n}` : `${n} ${unit}`;
}

/** A plain table: header row in the label style, rows separated by hairlines. Every cell is words, nothing is a picture. */
/** A figure: an optional sign or currency, digits, and optional separators, unit or percent sign. */
const FIGURE = /^[\s$€£¥+\-−(]*\d[\d,.\s%)]*[kKmM]?\s*$/;

export function table(id: string, data: TableData, theme: Theme, size: SizeSpec, step: number, o: TableOpts = {}): DesignElement {
  const scale = SCALES[size.scale];
  // A dense table (up to ten rows under a title on one slide) is 14 pt for up to eight rows and 12 pt for more (o.bodySize), with 8 px above and below each row.
  const body = o.dense ? { ...roleAt(scale, 'body', step), size: o.bodySize ?? 16, line: 1.25 } : roleAt(scale, 'body', step);
  const rowPad = o.rowPad ?? (o.dense ? 8 : size.gutter * 0.7);
  const label = roleAt(scale, 'label', 0);
  // A column of figures reads right, with its header; a column of words reads left. Room above and below keeps a rule off the words.
  // An empty cell does not decide the column: a figure column with one blank figure still reads right.
  const figureColumn = (i: number) => {
    const values = data.rows.map((r) => String(r[i] ?? '').trim()).filter(Boolean);
    return values.length > 0 && values.every((v) => FIGURE.test(v));
  };
  const cell = (tag: 'th' | 'td', text: string, i: number, rowIndex: number, header: boolean): DesignElement => el(`${id}-${rowIndex}-${i}`, tag, {
    'text-align': figureColumn(i) ? 'right' : 'left',
    // Each column after the first has room on its left, so a figure column never touches the next column.
    // Words after a right-aligned figure start well clear of it, or "$7,200" and "Council" read as one.
    padding: `${px(rowPad)} ${px(size.gutter * 0.5)} ${px(rowPad)} ${px(i === 0 ? 0 : size.gutter * (figureColumn(i - 1) && !figureColumn(i) ? 1.75 : 0.5))}`,
    'border-bottom': `${px(header ? theme.weight.rule : theme.weight.hairline)} solid ${header ? colour('ink') : colour('line')}`,
    'vertical-align': 'top',
    ...(header ? {
      'font-family': token('font-sans'), 'font-size': px(label.size), 'font-weight': '600', color: colour('muted'),
      'text-transform': 'uppercase', 'letter-spacing': '0.1em',
    } : {
      'font-family': token('font-sans'), 'font-size': px(body.size), 'line-height': String(body.line), color: colour('ink'),
    }),
  }, [{ text: text }]);
  const head = el(`${id}-head`, 'tr', {}, data.columns.map((c, i) => cell('th', c, i, 0, true)));
  const rows = data.rows.map((r, ri) => el(`${id}-row-${ri}`, 'tr', {}, r.map((c, i) => cell('td', c, i, ri + 1, false))));
  return el(id, 'table', { width: '100%', 'border-collapse': 'collapse', 'table-layout': 'auto', ...(o.extra ?? {}) }, [
    el(`${id}-thead`, 'thead', {}, [head]),
    el(`${id}-tbody`, 'tbody', {}, rows),
  ]);
}

export function picture(id: string, data: PictureData, o: PictureOpts = {}): DesignElement {
  return el(id, 'img', {
    width: '100%', height: '100%', 'object-fit': o.fit ?? 'cover', 'object-position': o.position ?? 'center', display: 'block',
    'min-height': '0', ...(o.extra ?? {}),
  }, [], { src: `asset:${data.asset}`, alt: data.alt });
}

/** Tokens for a theme, in the names the layouts use. */
export function themeTokens(theme: Theme): Array<{ name: string; value: string; kind: 'colour' | 'font' | 'size' | 'space' | 'radius' | 'other' }> {
  const c = theme.colours;
  const colours: Array<[string, string]> = [
    ['colour-paper', c.paper], ['colour-surface', c.surface], ['colour-ink', c.ink], ['colour-muted', c.muted], ['colour-line', c.line],
    ['colour-accent', c.accent], ['colour-on-accent', c.onAccent], ['colour-accent-2', c.accent2], ['colour-on-accent-2', c.onAccent2],
    ['colour-accent-3', c.accent3], ['colour-on-accent-3', c.onAccent3], ['colour-danger', c.danger],
    ...c.chart.map((v, i): [string, string] => [`colour-chart-${i + 1}`, v]),
  ];
  return [
    ...colours.map(([name, value]) => ({ name, value, kind: 'colour' as const })),
    { name: 'font-display', value: theme.fonts.display, kind: 'font' },
    { name: 'font-sans', value: theme.fonts.body, kind: 'font' },
    { name: 'font-mono', value: theme.fonts.mono, kind: 'font' },
    { name: 'radius-sm', value: `${theme.radius.sm}px`, kind: 'radius' },
    { name: 'radius-md', value: `${theme.radius.md}px`, kind: 'radius' },
    { name: 'radius-lg', value: `${theme.radius.lg}px`, kind: 'radius' },
    { name: 'weight-hairline', value: px(theme.weight.hairline), kind: 'other' },
    { name: 'weight-rule', value: px(theme.weight.rule), kind: 'other' },
    { name: 'weight-heavy', value: px(theme.weight.heavy), kind: 'other' },
  ];
}

/** The context a layout's build function receives. Missing slots answer undefined or an empty list. */
export function makeCtx(args: { theme: Theme; size: SizeSpec; content: Content; steps: Record<string, number>; layout: Layout }): BuildCtx {
  const { theme, size, content, steps } = args;
  const scale = SCALES[size.scale];
  const present = (name: string): boolean => {
    const v = content[name];
    if (v === undefined || v === null || v === '') return false;
    if (Array.isArray(v)) return v.length > 0;
    return true;
  };
  return {
    theme,
    size,
    scale,
    content,
    steps,
    has: present,
    text(name, role = 'body', o = {}) {
      if (!present(name)) return undefined;
      return words(o.id ?? name, role, String(content[name]), theme, scale, steps[name] ?? 0, o);
    },
    list(name, role = 'body', o = {}) {
      if (!present(name)) return [];
      const items = content[name] as string[];
      return items.map((value, i) => words(o.id ?? `${name}-${i}`, role, value, theme, scale, steps[name] ?? 0, o));
    },
    figures(name, o: FigureOpts = {}) {
      if (!present(name)) return [];
      const v = content[name];
      const role = o.role ?? 'figure';
      const one = (f: FigureData, id: string): DesignElement => group(id, stack(scale.small.size * 0.4, { 'align-items': o.align === 'center' ? 'center' : 'flex-start' }), [
        words(`${id}-value`, role, f.value, theme, scale, steps[name] ?? 0, { colour: o.colour ?? colour('ink'), align: o.align ?? 'left', id: `${id}-value`, extra: o.valueExtra }),
        words(`${id}-label`, o.labelRole ?? 'small', f.label, theme, scale, steps[name] ?? 0, { colour: o.labelColour ?? colour('muted'), align: o.align ?? 'left', id: `${id}-label` }),
      ], { keep: true })!;
      if (Array.isArray(v)) return (v as FigureData[]).map((f, i) => one(f, o.id ? `${o.id}-${i}` : `${name}-${i}`));
      return [one(v as FigureData, o.id ?? name)];
    },
    picture(name, o = {}) {
      if (!present(name)) return undefined;
      return picture(o.id ?? name, content[name] as PictureData, o);
    },
    chart(name, o) {
      if (!present(name) || !o) return undefined;
      const data = content[name] as ChartData;
      if (data.kind === 'bars') return barChart(o.id ?? name, data, theme, size, o);
      if (data.kind === 'line') return lineChart(o.id ?? name, data, theme, size, o);
      return donutChart(o.id ?? name, data, theme, size, o);
    },
    table(name, o = {}) {
      if (!present(name)) return undefined;
      return table(o.id ?? name, content[name] as TableData, theme, size, steps[name] ?? 0, o);
    },
  } as BuildCtx;
}

