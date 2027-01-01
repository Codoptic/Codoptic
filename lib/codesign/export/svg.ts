/**
 * SVG from the measured board: one file per board, drawn as nested groups that follow the page's own tree.
 * Each element is measured with its transform cleared (so its box is the layout box), then written with its transform,
 * its opacity and its clipping. Text stays text, one <text> per line, with its font family named. Inline SVG drawings are
 * carried across after a check that removes scripts, outside links and event attributes. Shadows are not kept and are named.
 * This is not a browser page inside <foreignObject>: design tools cannot open that.
 */
import type { Browser } from 'playwright';
import { FLUID_VIEWPORT_H, closeBrowser, openBrowser, settlePage } from '../look/draw';
import type { Design } from '../types';
import { designHtml } from './html';

export interface SvgStop {
  offset: number;
  color: string;
  opacity: number;
}

export type SvgDef =
  | { kind: 'linear'; id: string; x1: number; y1: number; x2: number; y2: number; stops: SvgStop[] }
  | { kind: 'radial'; id: string; transform: string; stops: SvgStop[] };

export type SvgItem =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill: string; rx: number; fillOpacity?: number; stroke?: string; strokeWidth?: number; strokeOpacity?: number; dash?: string; round?: boolean }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; stroke: string; strokeWidth: number; strokeOpacity?: number; dash?: string; round?: boolean }
  | { kind: 'image'; x: number; y: number; w: number; h: number; href: string; fit?: string }
  | { kind: 'text'; x: number; y: number; w: number; text: string; family: string; size: number; weight: string; fill: string; fillOpacity?: number; italic?: boolean; decoration?: string; letterSpacing?: number; rtl?: boolean }
  | { kind: 'drawing'; x: number; y: number; w: number; h: number; markup: string }
  | { kind: 'group'; transform: string; opacity?: number; clip?: { x: number; y: number; w: number; h: number; rx: number }; children: SvgItem[] };

/** XML escaping for text and attribute values: the five characters that can end or break an element. */
export function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

const num = (n: number): string => (Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '0');
/** Matrix values and opacities need more digits than a position: a turned box drifts by a pixel otherwise. */
const precise = (n: number): string => (Number.isFinite(n) ? String(Math.round(n * 1e6) / 1e6) : '0');

/** A picture address is kept only when it is a data address of an image, so the file never reaches outside. */
export function safeHref(href: string): string | undefined {
  return /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(href) ? href : undefined;
}

/** A drawing is kept only when it has no script, no object, no outside link and no event attribute. Checked again here. */
export function safeMarkup(markup: string): string | undefined {
  if (/<\s*(script|foreignObject|iframe|object|embed|style)\b/i.test(markup)) return undefined;
  if (/\son[a-z]+\s*=/i.test(markup)) return undefined;
  if (/(href|src)\s*=\s*"(?!#|data:image\/(png|jpeg|gif|webp);base64,)/i.test(markup)) return undefined;
  return markup;
}

interface RenderContext {
  defs: string[];
  clips: number;
}

/** One item, written in its group's own frame. */
function renderItem(item: SvgItem, ctx: RenderContext): string {
  if (item.kind === 'rect') {
    const rx = item.rx > 0 ? ` rx="${num(item.rx)}"` : '';
    const opacity = item.fillOpacity !== undefined && item.fillOpacity < 1 ? ` fill-opacity="${precise(item.fillOpacity)}"` : '';
    let stroke = '';
    if (item.stroke !== undefined) {
      stroke = ` stroke="${escapeXml(item.stroke)}" stroke-width="${num(item.strokeWidth ?? 1)}"`;
      if (item.strokeOpacity !== undefined && item.strokeOpacity < 1) stroke += ` stroke-opacity="${precise(item.strokeOpacity)}"`;
      if (item.dash) stroke += ` stroke-dasharray="${escapeXml(item.dash)}"`;
      if (item.round) stroke += ' stroke-linecap="round"';
    }
    return `<rect x="${num(item.x)}" y="${num(item.y)}" width="${num(item.w)}" height="${num(item.h)}"${rx} fill="${escapeXml(item.fill)}"${opacity}${stroke}/>`;
  }
  if (item.kind === 'line') {
    let extra = '';
    if (item.strokeOpacity !== undefined && item.strokeOpacity < 1) extra += ` stroke-opacity="${precise(item.strokeOpacity)}"`;
    if (item.dash) extra += ` stroke-dasharray="${escapeXml(item.dash)}"`;
    if (item.round) extra += ' stroke-linecap="round"';
    return `<line x1="${num(item.x1)}" y1="${num(item.y1)}" x2="${num(item.x2)}" y2="${num(item.y2)}" stroke="${escapeXml(item.stroke)}" stroke-width="${num(item.strokeWidth)}"${extra}/>`;
  }
  if (item.kind === 'image') {
    const href = safeHref(item.href);
    if (!href) return '';
    const fit = item.fit ? escapeXml(item.fit) : 'none';
    return `<image x="${num(item.x)}" y="${num(item.y)}" width="${num(item.w)}" height="${num(item.h)}" preserveAspectRatio="${fit}" href="${href}"/>`;
  }
  if (item.kind === 'drawing') return safeMarkup(item.markup) ?? '';
  if (item.kind === 'group') {
    const attrs = [`transform="${item.transform}"`];
    if (item.opacity !== undefined && item.opacity < 1) attrs.push(`opacity="${precise(item.opacity)}"`);
    if (item.clip) {
      ctx.clips += 1;
      const id = `cd-clip-${ctx.clips}`;
      const rx = item.clip.rx > 0 ? ` rx="${num(item.clip.rx)}"` : '';
      ctx.defs.push(`<clipPath id="${id}"><rect x="${num(item.clip.x)}" y="${num(item.clip.y)}" width="${num(item.clip.w)}" height="${num(item.clip.h)}"${rx}/></clipPath>`);
      attrs.push(`clip-path="url(#${id})"`);
    }
    return `<g ${attrs.join(' ')}>${item.children.map((child) => renderItem(child, ctx)).join('')}</g>`;
  }
  // text
  const weight = item.weight && item.weight !== '400' ? ` font-weight="${escapeXml(item.weight)}"` : '';
  // textLength fixes the line to the width the browser measured, so a program with other metrics keeps it in its place.
  const length = item.w > 0 ? ` textLength="${num(item.w)}" lengthAdjust="spacingAndGlyphs"` : '';
  const extra =
    (item.fillOpacity !== undefined && item.fillOpacity < 1 ? ` fill-opacity="${precise(item.fillOpacity)}"` : '') +
    (item.italic ? ' font-style="italic"' : '') +
    (item.decoration ? ` text-decoration="${escapeXml(item.decoration)}"` : '') +
    (item.letterSpacing ? ` letter-spacing="${num(item.letterSpacing)}"` : '') +
    (item.rtl ? ' direction="rtl"' : '');
  return `<text x="${num(item.x)}" y="${num(item.y)}" font-family="${escapeXml(item.family)}" font-size="${num(item.size)}"${weight}${length} fill="${escapeXml(item.fill)}"${extra} xml:space="preserve">${escapeXml(item.text)}</text>`;
}

function renderDef(def: SvgDef): string {
  const stops = def.stops.map((s) => `<stop offset="${precise(s.offset)}" stop-color="${escapeXml(s.color)}" stop-opacity="${precise(s.opacity)}"/>`).join('');
  if (def.kind === 'linear') {
    return `<linearGradient id="${def.id}" gradientUnits="userSpaceOnUse" x1="${num(def.x1)}" y1="${num(def.y1)}" x2="${num(def.x2)}" y2="${num(def.y2)}">${stops}</linearGradient>`;
  }
  return `<radialGradient id="${def.id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="${escapeXml(def.transform)}">${stops}</radialGradient>`;
}

/** The SVG document. Every string from the design is escaped; an unsafe picture or drawing is left out. */
export function svgDocument(width: number, height: number, items: SvgItem[], title: string, defs: SvgDef[] = []): string {
  const ctx: RenderContext = { defs: defs.map(renderDef), clips: 0 };
  const body = items.map((item) => renderItem(item, ctx));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(width)}" height="${num(height)}" viewBox="0 0 ${num(width)} ${num(height)}">`,
    `<title>${escapeXml(title)}</title>`,
    ctx.defs.length ? `<defs>${ctx.defs.join('')}</defs>` : '',
    ...body.filter(Boolean),
    '</svg>',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Every picture in the tree that is not a data address of an image: these are left out and counted. */
export function countMissingPictures(items: SvgItem[]): number {
  return items.reduce((n, item) => {
    if (item.kind === 'image') return n + (safeHref(item.href) === undefined ? 1 : 0);
    if (item.kind === 'group') return n + countMissingPictures(item.children);
    return n;
  }, 0);
}

/**
 * Read in the page. Transforms are cleared while the boxes are measured, then put back. The result is a tree of groups
 * in page order, each with its local matrix, opacity and clip, and a list of the gradients the tree refers to.
 */
export const SVG_IN_PAGE = `(() => {
  const root = document.querySelector('main') || document.querySelector('section[data-board]');
  const counts = { shadows: 0, unsupportedGradients: 0 };
  const defs = [];
  const out = { tree: null, defs, counts, height: 0 };
  if (!root) return out;

  const list = [];
  const walk = (e) => { list.push(e); if (e.tagName.toLowerCase() === 'svg') return; for (const c of e.children) walk(c); };
  walk(root);

  // Colours go through a canvas, so every form the browser accepts (oklch, named, hex) becomes rgb() with an alpha.
  const ctx2d = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const colourCache = new Map();
  const colour = (value) => {
    if (!value) return null;
    if (colourCache.has(value)) return colourCache.get(value);
    ctx2d.clearRect(0, 0, 1, 1);
    ctx2d.fillStyle = '#000';
    ctx2d.fillStyle = value;
    ctx2d.fillRect(0, 0, 1, 1);
    const d = ctx2d.getImageData(0, 0, 1, 1).data;
    const c = { fill: 'rgb(' + d[0] + ', ' + d[1] + ', ' + d[2] + ')', a: d[3] / 255 };
    colourCache.set(value, c);
    return c;
  };

  // Pass 1: remember each transform and its origin, then clear it, so every box read afterwards is the layout box.
  const transforms = new Map();
  for (const e of list) {
    const cs = getComputedStyle(e);
    if (cs.transform && cs.transform !== 'none') {
      let m = null;
      try { m = new DOMMatrix(cs.transform); } catch (err) { m = null; }
      const parts = cs.transformOrigin.split(' ');
      transforms.set(e, { m, ox: parseFloat(parts[0]) || 0, oy: parseFloat(parts[1]) || 0 });
    }
  }
  const infos = new Map();
  const saved = [];
  const textLines = (e) => {
    const lines = [];
    const cs = getComputedStyle(e);
    const size = parseFloat(cs.fontSize) || 16;
    for (const node of e.childNodes) {
      if (node.nodeType !== 3 || !node.data.trim()) continue;
      const byTop = new Map();
      for (const m of node.data.matchAll(/\\S+/g)) {
        const wr = document.createRange();
        wr.setStart(node, m.index);
        wr.setEnd(node, m.index + m[0].length);
        const rects = [...wr.getClientRects()].filter((q) => q.height > 0);
        if (!rects.length) continue;
        const q = rects[0];
        const key = Math.round(q.top);
        if (!byTop.has(key)) byTop.set(key, { words: [], left: q.left, top: q.top, right: q.right });
        const line = byTop.get(key);
        line.words.push(m[0]);
        // A right-to-left line starts with its rightmost word, so the edges are the least left and the most right of its words.
        line.left = Math.min(line.left, q.left);
        line.right = Math.max(line.right, q.right);
      }
      for (const line of byTop.values()) {
        let text = line.words.join(' ');
        if (cs.textTransform === 'uppercase') text = text.toUpperCase();
        else if (cs.textTransform === 'lowercase') text = text.toLowerCase();
        else if (cs.textTransform === 'capitalize') text = text.replace(/\\b\\p{L}/gu, (ch) => ch.toUpperCase());
        lines.push({ text, left: line.left, right: line.right, top: line.top, w: line.right - line.left, size });
      }
    }
    return lines;
  };
  const markupOf = (svgEl, r) => {
    const clone = svgEl.cloneNode(true);
    const live = [svgEl, ...svgEl.querySelectorAll('*')];
    const copies = [clone, ...clone.querySelectorAll('*')];
    const props = ['fill', 'stroke', 'stroke-width', 'stroke-opacity', 'fill-opacity', 'opacity', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'display', 'visibility'];
    for (let i = 0; i < live.length && i < copies.length; i++) {
      const cs = getComputedStyle(live[i]);
      for (const p of props) copies[i].setAttribute(p, cs.getPropertyValue(p));
    }
    for (const bad of [...clone.querySelectorAll('script, foreignObject, iframe, object, embed, style')]) bad.remove();
    for (const el of [clone, ...clone.querySelectorAll('*')]) {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on')) { el.removeAttribute(attr.name); continue; }
        if (name === 'href' || name === 'xlink:href' || name === 'src') {
          const v = attr.value.trim();
          if (!(v.startsWith('#') || /^data:image\\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(v))) el.removeAttribute(attr.name);
        }
      }
    }
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(r.width));
    clone.setAttribute('height', String(r.height));
    clone.removeAttribute('style');
    return new XMLSerializer().serializeToString(clone);
  };
  try {
    for (const [e] of transforms) {
      saved.push([e, e.style.transform, e.style.transition]);
      e.style.transition = 'none';
      e.style.transform = 'none';
    }
    for (const e of list) {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      const tag = e.tagName.toLowerCase();
      infos.set(e, { r, cs, t: transforms.get(e) || null, lines: tag === 'svg' ? [] : textLines(e), markup: tag === 'svg' ? markupOf(e, r) : null });
    }
  } finally {
    for (const [e, tr, trans] of saved) { e.style.transform = tr; e.style.transition = trans; }
  }

  const splitTop = (s) => {
    const parts = [];
    let depth = 0;
    let cur = '';
    for (const ch of s) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  };

  // A gradient the file can carry: linear at any angle, or radial centred as a circle or an ellipse. Anything else is named.
  const gradientDef = (value, w, h) => {
    const m = /^(linear|radial)-gradient\\(([\\s\\S]*)\\)$/.exec(value);
    if (!m) return null;
    const args = splitTop(m[2]);
    const linear = m[1] === 'linear';
    const first = args[0] || '';
    let rest = args;
    let angle = 180;
    let circle = false;
    if (linear) {
      if (/^-?[\\d.]+deg$/.test(first)) { angle = parseFloat(first); rest = args.slice(1); }
      else if (/^to\\s+/.test(first)) {
        const words = first.split(/\\s+/).slice(1);
        const map = { top: 0, right: 90, bottom: 180, left: 270 };
        if (words.length !== 1 || map[words[0]] === undefined) return 'unsupported';
        angle = map[words[0]];
        rest = args.slice(1);
      }
    } else if (/^(circle|ellipse|at\\s+(center|50%\\s+50%))(\\s+(circle|ellipse|at\\s+(center|50%\\s+50%)))*$/.test(first)) {
      circle = /circle/.test(first);
      rest = args.slice(1);
    } else if (/^(circle|ellipse|at|closest|farthest)/.test(first)) {
      return 'unsupported';
    }
    if (rest.length < 2) return 'unsupported';
    const L = linear ? Math.abs(w * Math.sin(angle * Math.PI / 180)) + Math.abs(h * Math.cos(angle * Math.PI / 180)) : 0;
    const radius = Math.sqrt((w / 2) * (w / 2) + (h / 2) * (h / 2));
    const stops = [];
    const pos = [];
    for (const item of rest) {
      const mm = /^([\\s\\S]*?)\\s+(-?[\\d.]+)(%|px)$/.exec(item);
      const c = colour(mm ? mm[1] : item);
      if (!c) return 'unsupported';
      let f = null;
      if (mm) {
        const v = parseFloat(mm[2]);
        if (mm[3] === '%') f = v / 100;
        else if (linear) f = L > 0 ? v / L : 0;
        else f = v / (circle ? radius : Math.max(w, h) / 2 * Math.SQRT2);
      }
      pos.push(f);
      stops.push(c);
    }
    if (pos[0] === null) pos[0] = 0;
    if (pos[pos.length - 1] === null) pos[pos.length - 1] = 1;
    // A missing position sits evenly between the known positions either side of it.
    for (let i = 0; i < pos.length; i++) {
      if (pos[i] !== null) continue;
      let a = i - 1;
      while (pos[a] === null) a--;
      let b = i + 1;
      while (pos[b] === null) b++;
      pos[i] = pos[a] + (pos[b] - pos[a]) * (i - a) / (b - a);
    }
    for (let i = 1; i < pos.length; i++) pos[i] = Math.max(pos[i], pos[i - 1]);
    const outStops = stops.map((c, i) => ({ offset: Math.min(1, Math.max(0, pos[i])), color: c.fill, opacity: c.a }));
    const id = 'cd-grad-' + (defs.length + 1);
    if (linear) {
      const rad = angle * Math.PI / 180;
      const dx = Math.sin(rad);
      const dy = -Math.cos(rad);
      const cx = w / 2;
      const cy = h / 2;
      defs.push({ kind: 'linear', id, x1: cx - dx * L / 2, y1: cy - dy * L / 2, x2: cx + dx * L / 2, y2: cy + dy * L / 2, stops: outStops });
    } else {
      // Farthest-corner sizes: a circle reaches the corner, an ellipse keeps the box's proportions.
      const rx = circle ? radius : (w / 2) * Math.SQRT2;
      const ry = circle ? radius : (h / 2) * Math.SQRT2;
      defs.push({ kind: 'radial', id, transform: 'matrix(' + rx + ' 0 0 ' + ry + ' ' + (w / 2) + ' ' + (h / 2) + ')', stops: outStops });
    }
    return id;
  };

  const radiusOf = (cs) => parseFloat(cs.borderTopLeftRadius) || 0;
  const dashOf = (style, bw) => (style === 'dashed' ? (bw * 3) + ' ' + (bw * 3) : style === 'dotted' ? '0 ' + (bw * 2) : null);
  const visibleSide = (s) => s.w > 0 && s.st !== 'none' && s.st !== 'hidden' && s.c && s.c.a > 0;

  const build = (e, parentRect) => {
    const info = infos.get(e);
    if (!info) return null;
    const { r, cs } = info;
    if (cs.display === 'none') return null;
    const opacity = parseFloat(cs.opacity);
    if (!(opacity > 0)) return null;
    const rel = parentRect ? { x: r.left - parentRect.left, y: r.top - parentRect.top } : { x: 0, y: 0 };
    let m = new DOMMatrix().translateSelf(rel.x, rel.y);
    if (info.t && info.t.m) {
      m = m.translateSelf(info.t.ox, info.t.oy).multiplySelf(info.t.m).translateSelf(-info.t.ox, -info.t.oy);
    }
    const transform = 'matrix(' + [m.a, m.b, m.c, m.d, m.e, m.f].map((v) => Math.round(v * 1e6) / 1e6).join(' ') + ')';
    const w = r.width;
    const h = r.height;
    const tag = e.tagName.toLowerCase();
    const own = [];
    let paintCount = 0;
    if (cs.boxShadow && cs.boxShadow !== 'none' && cs.visibility === 'visible') counts.shadows += 1;
    if (cs.visibility === 'visible' && w > 0 && h > 0) {
      const rad = radiusOf(cs);
      const bg = colour(cs.backgroundColor);
      if (bg && bg.a > 0) own.push({ kind: 'rect', x: 0, y: 0, w, h, fill: bg.fill, rx: rad, fillOpacity: bg.a });
      if (cs.backgroundImage && cs.backgroundImage !== 'none') {
        const layers = splitTop(cs.backgroundImage);
        const id = layers.length === 1 ? gradientDef(layers[0], w, h) : 'unsupported';
        if (id && id !== 'unsupported') own.push({ kind: 'rect', x: 0, y: 0, w, h, fill: 'url(#' + id + ')', rx: rad });
        else counts.unsupportedGradients += 1;
      }
      const sides = ['Top', 'Right', 'Bottom', 'Left'].map((s) => ({ w: parseFloat(cs['border' + s + 'Width']) || 0, st: cs['border' + s + 'Style'], c: colour(cs['border' + s + 'Color']) }));
      const active = sides.filter(visibleSide);
      if (active.length === 4 && sides.every((s) => s.w === sides[0].w && s.st === sides[0].st && s.c.fill === sides[0].c.fill && s.c.a === sides[0].c.a)) {
        const bw = sides[0].w;
        own.push({ kind: 'rect', x: bw / 2, y: bw / 2, w: w - bw, h: h - bw, rx: Math.max(0, rad - bw / 2), fill: 'none', stroke: sides[0].c.fill, strokeWidth: bw, strokeOpacity: sides[0].c.a, dash: dashOf(sides[0].st, bw) || undefined, round: sides[0].st === 'dotted' });
      } else {
        sides.forEach((s, i) => {
          if (!visibleSide(s)) return;
          const t = s.w;
          const seg = i === 0 ? [0, t / 2, w, t / 2] : i === 1 ? [w - t / 2, 0, w - t / 2, h] : i === 2 ? [0, h - t / 2, w, h - t / 2] : [t / 2, 0, t / 2, h];
          own.push({ kind: 'line', x1: seg[0], y1: seg[1], x2: seg[2], y2: seg[3], stroke: s.c.fill, strokeWidth: t, strokeOpacity: s.c.a, dash: dashOf(s.st, t) || undefined, round: s.st === 'dotted' });
        });
      }
      // Everything before this mark is the element's own background and frame, which are painted outside the overflow cut.
      paintCount = own.length;
      if (tag === 'img') own.push({ kind: 'image', x: 0, y: 0, w, h, href: e.currentSrc || e.getAttribute('src') || '', fit: ({ fill: 'none', contain: 'xMidYMid meet', cover: 'xMidYMid slice', 'scale-down': 'xMidYMid meet' })[cs.objectFit] });
      if (tag === 'svg' && info.markup) own.push({ kind: 'drawing', x: 0, y: 0, w, h, markup: info.markup });
      for (const line of info.lines) {
        const fg = colour(cs.color);
        const decorations = [];
        if (/underline/.test(cs.textDecorationLine)) decorations.push('underline');
        if (/line-through/.test(cs.textDecorationLine)) decorations.push('line-through');
        const ls = cs.letterSpacing && cs.letterSpacing !== 'normal' ? parseFloat(cs.letterSpacing) : 0;
        own.push({
          kind: 'text',
          // Right-to-left text runs leftwards from its x, so it starts at the right edge of its line.
          x: (cs.direction === 'rtl' ? line.right : line.left) - r.left,
          y: line.top - r.top + line.size * 0.8,
          w: line.w,
          text: line.text,
          family: cs.fontFamily,
          size: line.size,
          weight: cs.fontWeight,
          fill: fg ? fg.fill : 'rgb(0, 0, 0)',
          fillOpacity: fg ? fg.a : 1,
          italic: cs.fontStyle === 'italic' || cs.fontStyle === 'oblique',
          decoration: decorations.join(' ') || undefined,
          letterSpacing: ls || undefined,
          rtl: cs.direction === 'rtl',
        });
      }
    }
    const kids = [];
    if (tag !== 'svg') {
      for (const c of e.children) {
        const n = build(c, r);
        if (n) kids.push({ z: parseInt(infos.get(c) ? infos.get(c).cs.zIndex : '0', 10) || 0, n });
      }
      kids.sort((a, b) => a.z - b.z);
    }
    const paint = own.slice(0, paintCount);
    const content = [...own.slice(paintCount), ...kids.map((k) => k.n)];
    let children;
    if (tag !== 'svg' && [cs.overflowX, cs.overflowY].some((v) => v && v !== 'visible')) {
      // Content that overflows is cut at the padding box, inside the border, as the browser cuts it. The frame and background stay whole.
      const bl = parseFloat(cs.borderLeftWidth) || 0;
      const br = parseFloat(cs.borderRightWidth) || 0;
      const bt = parseFloat(cs.borderTopWidth) || 0;
      const bb = parseFloat(cs.borderBottomWidth) || 0;
      const clip = { x: bl, y: bt, w: Math.max(0, w - bl - br), h: Math.max(0, h - bt - bb), rx: Math.max(0, radiusOf(cs) - Math.max(bl, bt)) };
      children = [...paint];
      if (content.length) children.push({ kind: 'group', transform: 'matrix(1 0 0 1 0 0)', clip, children: content });
    } else {
      children = [...paint, ...content];
    }
    if (children.length === 0) return null;
    const node = { kind: 'group', transform, children };
    if (opacity < 1) node.opacity = opacity;
    return node;
  };

  const rootInfo = infos.get(root);
  out.tree = build(root, null);
  out.height = rootInfo ? rootInfo.r.height : 0;
  return out;
})()`;

export interface SvgPageRead {
  tree: SvgItem | null;
  defs: SvgDef[];
  counts: { shadows: number; unsupportedGradients: number };
  height: number;
}

/** The plain-words notes for what the SVG could not keep. */
export function svgNotes(counts: { gradients: number; shadows: number; borders: number; missingPictures: number }): string[] {
  const notes = ['Text is kept as text, with its font named. Install that font to edit it the same way.'];
  const pairs: Array<[number, string]> = [
    [counts.shadows, 'shadow'],
    [counts.gradients, 'gradient'],
    [counts.borders, 'border'],
  ];
  for (const [n, word] of pairs) {
    if (n > 0) notes.push(`${n} ${word}${n === 1 ? ' was' : 's were'} not kept, because SVG here keeps solid fills, plain borders and simple gradients only.`);
  }
  if (counts.missingPictures > 0) notes.push(`${counts.missingPictures} ${counts.missingPictures === 1 ? 'picture is' : 'pictures are'} not in the design, so ${counts.missingPictures === 1 ? 'it was' : 'they were'} left out.`);
  return notes;
}

export interface SvgResult {
  svg: string;
  notes: string[];
}

/** One board as SVG, drawn in the headless browser from the offline document and read from its measured boxes. */
export async function exportBoardSvg(source: Design, boardId: string, assets: Record<string, string>, browser?: Browser): Promise<SvgResult> {
  const design = source;
  const board = design.boards.find((b) => b.id === boardId);
  if (!board) throw new Error(`There is no board "${boardId}".`);
  const owned = browser ? undefined : await openBrowser();
  const host = browser ?? owned!;
  try {
    const page = await host.newPage({ viewport: { width: Math.round(board.w), height: board.fluid ? FLUID_VIEWPORT_H : Math.round(board.h) } });
    try {
      await page.setContent(designHtml(design, [boardId], { assets }), { waitUntil: 'load' });
      await settlePage(page);
      const read = (await page.evaluate(SVG_IN_PAGE)) as SvgPageRead;
      const items: SvgItem[] = read.tree ? [read.tree] : [];
      const missingPictures = countMissingPictures(items);
      const height = board.fluid ? Math.max(1, read.height) : board.h;
      const svg = svgDocument(board.w, height, items, board.name || design.title, read.defs);
      return { svg, notes: svgNotes({ gradients: read.counts.unsupportedGradients, shadows: read.counts.shadows, borders: 0, missingPictures }) };
    } finally {
      await page.close();
    }
  } finally {
    await closeBrowser(owned);
  }
}
