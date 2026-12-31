/**
 * Drawing parts: line icons, shapes, rings, sparklines, wave edges, picture frames and a quiet placeholder for a missing
 * picture. Every part is a plain element or inline SVG that this library writes, drawn in the theme's colour tokens, so a
 * person can change one colour and the whole board follows. Nothing here draws a grey box.
 * Every icon shares one stroke weight (STROKE, in a 24-unit grid), so a set of icons reads as one family.
 */
import { colour, el, px } from './build';
import type { Style } from './build';
import type { DesignElement, DesignNode } from '../types';
import type { Theme } from './types';
import { WEB_ICONS } from './parts-web';

/** One stroke weight for every icon, in icon units. */
export const STROKE = 1.75;

/** Icon geometry on a 24-unit grid. Each entry is a list of shapes; a shape is a path, rect, circle or line. */
type Shape =
  | { t: 'path'; d: string }
  | { t: 'rect'; x: number; y: number; w: number; h: number; rx?: number }
  | { t: 'circle'; cx: number; cy: number; r: number };

export const ICONS: Record<string, Shape[]> = {
  check: [{ t: 'path', d: 'M5 12.5l4.5 4.5L19 7' }],
  arrow: [{ t: 'path', d: 'M5 12h14' }, { t: 'path', d: 'M13 6l6 6-6 6' }],
  star: [{ t: 'path', d: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 17l-5.2 2.6 1-5.8-4.3-4.1 5.9-.8z' }],
  pin: [{ t: 'path', d: 'M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z' }, { t: 'circle', cx: 12, cy: 9.5, r: 2.5 }],
  calendar: [{ t: 'rect', x: 3, y: 5, w: 18, h: 16, rx: 2 }, { t: 'path', d: 'M3 10h18' }, { t: 'path', d: 'M8 3v4M16 3v4' }],
  clock: [{ t: 'circle', cx: 12, cy: 12, r: 9 }, { t: 'path', d: 'M12 7v5l3 2' }],
  wallet: [{ t: 'rect', x: 3, y: 7, w: 18, h: 13, rx: 2 }, { t: 'path', d: 'M3 11h18M16 15h2' }],
  mail: [{ t: 'rect', x: 3, y: 5, w: 18, h: 14, rx: 2 }, { t: 'path', d: 'M3 7l9 6 9-6' }],
  users: [
    { t: 'circle', cx: 9, cy: 8, r: 3.5 },
    { t: 'path', d: 'M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6' },
    { t: 'circle', cx: 17, cy: 9, r: 2.5 },
    { t: 'path', d: 'M16 14.2c3 .2 5.5 2.4 5.5 5.8' },
  ],
  chart: [{ t: 'path', d: 'M3 20h18' }, { t: 'path', d: 'M6 16v-5M11 16V7M16 16v-8' }],
  leaf: [{ t: 'path', d: 'M5 19C5 10 10 5 20 4c0 10-5 15-14 15z' }, { t: 'path', d: 'M5 19l7-7' }],
  heart: [{ t: 'path', d: 'M12 20s-7.5-4.6-7.5-10A4.2 4.2 0 0 1 12 7.6 4.2 4.2 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z' }],
  shield: [{ t: 'path', d: 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z' }],
  bolt: [{ t: 'path', d: 'M13 2L4 14h7l-1 8 9-12h-7z' }],
  cup: [{ t: 'path', d: 'M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z' }, { t: 'path', d: 'M17 10h1.5a2.5 2.5 0 0 1 0 5H17' }, { t: 'path', d: 'M8 3v2M12 3v2' }],
  book: [{ t: 'path', d: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z' }, { t: 'path', d: 'M4 19V5' }],
  camera: [{ t: 'rect', x: 3, y: 7, w: 18, h: 13, rx: 2 }, { t: 'path', d: 'M8 7l1.5-3h5L16 7' }, { t: 'circle', cx: 12, cy: 13.5, r: 3.5 }],
  search: [{ t: 'circle', cx: 11, cy: 11, r: 7 }, { t: 'path', d: 'M20 20l-4.2-4.2' }],
  plus: [{ t: 'path', d: 'M12 5v14M5 12h14' }],
  phone: [{ t: 'path', d: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z' }],
  globe: [{ t: 'circle', cx: 12, cy: 12, r: 9 }, { t: 'path', d: 'M3 12h18' }, { t: 'path', d: 'M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z' }],
  truck: [{ t: 'rect', x: 2, y: 6, w: 12, h: 10, rx: 1 }, { t: 'path', d: 'M14 10h4l3 3v3h-7' }, { t: 'circle', cx: 6.5, cy: 17.5, r: 1.8 }, { t: 'circle', cx: 17.5, cy: 17.5, r: 1.8 }],
  home: [{ t: 'path', d: 'M4 11l8-7 8 7' }, { t: 'path', d: 'M6 10v10h12V10' }],
  gear: [{ t: 'circle', cx: 12, cy: 12, r: 3 }, { t: 'path', d: 'M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1' }],
  sun: [{ t: 'circle', cx: 12, cy: 12, r: 4 }, { t: 'path', d: 'M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8' }],
};

export const ICON_NAMES = Object.keys(ICONS);

/** One line icon: a square SVG on a 24-unit grid, drawn in one colour with the shared stroke. */
export function icon(id: string, name: string, o: { size: number; colourName?: string }): DesignElement {
  const shapes = ICONS[name] ?? WEB_ICONS[name] ?? ICONS.star!;
  const stroke = colour(o.colourName ?? 'ink');
  const style: Style = { width: px(o.size), height: px(o.size), 'flex-shrink': '0', display: 'block', overflow: 'visible' };
  const children: DesignNode[] = shapes.map((s, i) => {
    const sid = `${id}-${i}`;
    const drawStyle: Style = { fill: 'none', stroke, 'stroke-width': String(STROKE), 'stroke-linecap': 'round' };
    if (s.t === 'path') return el(sid, 'path', drawStyle, [], { d: s.d });
    if (s.t === 'circle') return el(sid, 'circle', drawStyle, [], { cx: String(s.cx), cy: String(s.cy), r: String(s.r) });
    return el(sid, 'rect', drawStyle, [], { x: String(s.x), y: String(s.y), width: String(s.w), height: String(s.h), rx: String(s.rx ?? 0) });
  });
  return el(id, 'svg', style, children, { viewBox: '0 0 24 24' });
}

/** A solid block of a theme colour. Decorative: no words, no picture. */
export function block(id: string, w: string, h: string, colourName = 'accent', extra: Style = {}): DesignElement {
  return el(id, 'div', { width: w, height: h, background: colour(colourName), 'flex-shrink': '0', ...extra });
}

/** A disc or half disc, drawn as a box with a round or half-round corner. `side` picks which half is kept. */
export function disc(id: string, d: number, colourName = 'accent', side?: 'left' | 'right' | 'top' | 'bottom'): DesignElement {
  const radius = side === 'left' ? `${px(d)} 0 0 ${px(d)}` : side === 'right' ? `0 ${px(d)} ${px(d)} 0` : side === 'top' ? `${px(d)} ${px(d)} 0 0` : side === 'bottom' ? `0 0 ${px(d)} ${px(d)}` : '50%';
  const w = side === 'left' || side === 'right' ? d / 2 : d;
  const h = side === 'top' || side === 'bottom' ? d / 2 : d;
  return el(id, 'div', { width: px(w), height: px(h), background: colour(colourName), 'border-radius': radius, 'flex-shrink': '0' });
}

/** Stripes: parallel lines of one colour across a box, drawn as SVG so the count stays exact. */
export function stripes(id: string, w: number, h: number, colourName = 'accent', count = 6): DesignElement {
  const lines = Array.from({ length: count }, (_, i) => {
    const x = ((i + 1) * w) / (count + 1);
    return el(`${id}-s${i}`, 'line', { stroke: colour(colourName), 'stroke-width': String(Math.max(2, w / (count * 6))) }, [], { x1: String(x), y1: '0', x2: String(x), y2: String(h) });
  });
  return el(id, 'svg', { width: px(w), height: px(h), display: 'block', 'flex-shrink': '0' }, lines, { viewBox: `0 0 ${w} ${h}` });
}

/** A progress ring: a track and one arc for the fraction, both in theme colours. Centre text is a separate element. */
export function ring(id: string, fraction: number, size: number, o: { colourName?: string; trackName?: string; weight?: number } = {}): DesignElement {
  const f = Math.min(1, Math.max(0, fraction));
  const stroke = o.weight ?? Math.max(4, size / 12);
  const r = (size - stroke) / 2;
  const c = size / 2;
  const track = el(`${id}-track`, 'circle', { fill: 'none', stroke: colour(o.trackName ?? 'line'), 'stroke-width': px(stroke) }, [], { cx: String(c), cy: String(c), r: String(r) });
  const children: DesignNode[] = [track];
  if (f > 0) {
    const end = f >= 1 ? 359.99 : f * 360;
    const rad = (deg: number) => ((deg - 90) * Math.PI) / 180;
    const x0 = c + r * Math.cos(rad(0));
    const y0 = c + r * Math.sin(rad(0));
    const x1 = c + r * Math.cos(rad(end));
    const y1 = c + r * Math.sin(rad(end));
    const large = end > 180 ? 1 : 0;
    children.push(el(`${id}-arc`, 'path', { fill: 'none', stroke: colour(o.colourName ?? 'accent'), 'stroke-width': px(stroke), 'stroke-linecap': 'round' }, [], {
      d: `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    }));
  }
  return el(id, 'svg', { width: px(size), height: px(size), display: 'block', 'flex-shrink': '0' }, children, { viewBox: `0 0 ${size} ${size}` });
}

/** A sparkline: one polyline through the values, scaled to the box. No axes, no labels. */
export function sparkline(id: string, values: number[], w: number, h: number, o: { colourName?: string; weight?: number } = {}): DesignElement {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const pad = (o.weight ?? 3) + 1;
  const pts = values.map((v, i) => {
    const x = values.length === 1 ? w / 2 : (i * (w - pad * 2)) / (values.length - 1) + pad;
    const y = h - pad - ((v - lo) / span) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const d = 'M ' + pts.replace(/ /g, ' L ');
  return el(id, 'svg', { width: px(w), height: px(h), display: 'block', overflow: 'visible', 'flex-shrink': '0' }, [
    el(`${id}-line`, 'path', { fill: 'none', stroke: colour(o.colourName ?? 'accent'), 'stroke-width': px(o.weight ?? 3), 'stroke-linecap': 'round' }, [], { d }),
  ], { viewBox: `0 0 ${w} ${h}` });
}

/** A wave along the top edge of a block of colour: the block is a box, the wave is its top. */
export function waveEdge(id: string, w: number, h: number, colourName = 'accent', amp = 0.12): DesignElement {
  const a = h * amp;
  const d = `M 0 ${a.toFixed(1)} C ${(w * 0.25).toFixed(1)} 0 ${(w * 0.5).toFixed(1)} ${(a * 2).toFixed(1)} ${(w * 0.5).toFixed(1)} ${a.toFixed(1)} S ${(w * 0.75).toFixed(1)} 0 ${w} ${a.toFixed(1)} L ${w} ${h} L 0 ${h} Z`;
  return el(id, 'svg', { width: px(w), height: px(h), display: 'block', 'flex-shrink': '0' }, [
    el(`${id}-wave`, 'path', { fill: colour(colourName) }, [], { d }),
  ], { viewBox: `0 0 ${w} ${h}` });
}

/** A radius for a picture frame, by the theme's shape language. */
export function frameRadius(theme: Theme, d: number): string {
  switch (theme.shape) {
    case 'round': return px(theme.radius.lg);
    case 'playful': return px(d / 2);
    case 'ruled':
    case 'angular':
      return '0';
  }
}

/** A picture frame: the picture's box, cut to the theme's shape. `arch` gives a tall round top, `circle` a full disc. */
export function frame(id: string, theme: Theme, shape: 'rect' | 'arch' | 'circle', child: DesignElement, d = 320): DesignElement {
  const style: Style = { overflow: 'hidden', display: 'block', 'min-height': '0', 'min-width': '0', 'flex-shrink': '0' };
  if (shape === 'circle') {
    style['border-radius'] = '50%';
    style.width = px(d);
    style.height = px(d);
  } else if (shape === 'arch') {
    style['border-radius'] = `${px(d / 2)} ${px(d / 2)} 0 0`;
  } else {
    style['border-radius'] = frameRadius(theme, d);
  }
  if (theme.shape === 'ruled') style.border = `${px(theme.weight.hairline)} solid ${colour('line')}`;
  return el(id, 'div', style, [child]);
}

/** A quiet stand-in for a missing picture: a field of the surface colour with a few diagonal lines in the line colour. Every line stays inside the box. */
export function placeholder(id: string, w: number, h: number, colourName = 'line'): DesignElement {
  const step = Math.max(24, Math.round(Math.min(w, h) / 9));
  const lines: DesignNode[] = [];
  const add = (x1: number, y1: number, x2: number, y2: number) => {
    lines.push(el(`${id}-l${lines.length}`, 'line', { stroke: colour(colourName), 'stroke-width': '1', opacity: '0.6' }, [], { x1: String(x1), y1: String(y1), x2: String(x2), y2: String(y2) }));
  };
  for (let x0 = 0; x0 <= w; x0 += step) {
    const x2 = Math.min(x0 + h, w);
    add(x0, h, x2, h - (x2 - x0));
  }
  for (let y0 = step; y0 < h; y0 += step) {
    const t = Math.min(y0, w);
    add(0, y0, t, y0 - t);
  }
  return el(id, 'svg', { width: px(w), height: px(h), display: 'block', background: colour('surface'), 'flex-shrink': '0' }, lines, { viewBox: `0 0 ${w} ${h}` });
}

