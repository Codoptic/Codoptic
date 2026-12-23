/**
 * Node outlines: geometry, drawing markup, label placement and sizing.
 *
 * One description per shape serves the canvas, the string export and the layout, so an edge can be made to meet the
 * outline it is drawn to (`fitRoutedEdge`) and a label can be kept inside it. Every shape is described by:
 *   - `contains`: the exact region the outline encloses, used to find where an edge crosses it;
 *   - `markup`: the SVG drawn for it (outline first, detail strokes after);
 *   - `size`: the box the layout must give a node of that shape so its label fits inside.
 */

import type { ColorName, IRNode, NodeShape, Point } from '../ir/types';
import type { LayoutRect } from '../layout/elk';
import { measureText, nodeLabelLayout, nodeSize } from '../layout/measure';
import type { ColorPalette } from './theme';
import { getIcon } from '../icons/registry';
import type { RoutedEdgePath } from './edgePath';

export const ICON_SIZE = 14;
const NODE_BASELINE_CENTER_FACTOR = 1.05;
const CLASS_HEADER_HEIGHT = 28;
const CLASS_ROW_HEIGHT = 15;
const CLASS_MEMBER_FONT = 10.5;
const CLASS_NAME_FONT = 12;
const ACTOR_FIGURE_HEIGHT = 44;
const ACTOR_LABEL_GAP = 6;

/** Shapes whose label is drawn centred, because their outline narrows toward the top and bottom. */
const CENTRED_SHAPES = new Set<NodeShape>(['diamond', 'circle', 'hexagon', 'cloud']);

export type ShapeBox = LayoutRect;

function cylinderCapRy(h: number): number {
  return Math.min(12, Math.max(6, h * 0.14));
}

function queueCapRx(w: number): number {
  return Math.min(10, Math.max(5, w * 0.07));
}

function hexInset(w: number): number {
  return w * 0.16;
}

/** A cloud's outline as a fraction of its half-width and half-height, by angle: bumps around the rim. */
function cloudRadius(theta: number): number {
  return 0.84 + 0.16 * Math.abs(Math.cos(2.5 * theta));
}

/** The bottom edge of a document: a shallow wave, so the sheet reads as paper. */
function documentBottom(box: ShapeBox, x: number): number {
  const t = (x - box.x) / box.width;
  return box.y + box.height * (0.88 - 0.06 * Math.sin(2 * Math.PI * t));
}

function inEllipse(p: Point, cx: number, cy: number, rx: number, ry: number): boolean {
  if (rx <= 0 || ry <= 0) return false;
  const nx = (p.x - cx) / rx;
  const ny = (p.y - cy) / ry;
  return nx * nx + ny * ny <= 1 + 1e-9;
}

function inBox(p: Point, box: ShapeBox): boolean {
  return p.x >= box.x - 1e-9 && p.x <= box.x + box.width + 1e-9 && p.y >= box.y - 1e-9 && p.y <= box.y + box.height + 1e-9;
}

function inPolygon(p: Point, vertices: Point[]): boolean {
  // Convex polygon, vertices in order: the point is inside when it is on the same side of every edge.
  let sign = 0;
  for (let i = 0; i < vertices.length; i += 1) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % vertices.length]!;
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (Math.abs(cross) < 1e-9) continue;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

export function hexVertices(box: ShapeBox): Point[] {
  const i = hexInset(box.width);
  const { x, y, width: w, height: h } = box;
  const cy = y + h / 2;
  return [
    { x: x + i, y },
    { x: x + w - i, y },
    { x: x + w, y: cy },
    { x: x + w - i, y: y + h },
    { x: x + i, y: y + h },
    { x, y: cy },
  ];
}

/** The figure of an actor: head, body, arms and legs, drawn in a box of the figure's own size. */
function actorFigure(box: ShapeBox) {
  const cx = box.x + box.width / 2;
  return {
    cx,
    headR: 7,
    headY: box.y + 7,
    top: box.y,
    bottom: box.y + ACTOR_FIGURE_HEIGHT,
    halfSpan: 11,
  };
}

/** Whether a point is inside a shape's outline (boundary included). */
export function containsPoint(shape: NodeShape | null, box: ShapeBox, p: Point): boolean {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  switch (shape) {
    case 'rounded': {
      const r = Math.min(box.width, box.height) / 2;
      if (!inBox(p, box)) return false;
      const left = box.x + r;
      const right = box.x + box.width - r;
      if (p.x < left) return inEllipse(p, left, cy, r, r);
      if (p.x > right) return inEllipse(p, right, cy, r, r);
      return true;
    }
    case 'cylinder': {
      const ry = cylinderCapRy(box.height);
      if (p.x < box.x - 1e-9 || p.x > box.x + box.width + 1e-9) return false;
      if (p.y < box.y + ry) return inEllipse(p, cx, box.y + ry, box.width / 2, ry);
      if (p.y > box.y + box.height - ry) return inEllipse(p, cx, box.y + box.height - ry, box.width / 2, ry);
      return true;
    }
    case 'queue': {
      const rx = queueCapRx(box.width);
      if (!inBox(p, box)) return false;
      if (p.x < box.x + rx) return inEllipse(p, box.x + rx, cy, rx, box.height / 2);
      if (p.x > box.x + box.width - rx) return inEllipse(p, box.x + box.width - rx, cy, rx, box.height / 2);
      return true;
    }
    case 'document': {
      if (p.x < box.x - 1e-9 || p.x > box.x + box.width + 1e-9 || p.y < box.y - 1e-9) return false;
      const clamped = Math.min(Math.max(p.x, box.x), box.x + box.width);
      return p.y <= documentBottom(box, clamped) + 1e-9;
    }
    case 'cloud': {
      const rx = box.width / 2;
      const ry = box.height / 2;
      const nx = (p.x - cx) / rx;
      const ny = (p.y - cy) / ry;
      return Math.hypot(nx, ny) <= cloudRadius(Math.atan2(ny, nx)) + 1e-9;
    }
    case 'diamond': {
      const dx = Math.abs(p.x - cx) / (box.width / 2);
      const dy = Math.abs(p.y - cy) / (box.height / 2);
      return dx + dy <= 1 + 1e-9;
    }
    case 'hexagon':
      return inPolygon(p, hexVertices(box));
    case 'circle':
      return inEllipse(p, cx, cy, box.width / 2, box.height / 2);
    case 'actor': {
      const figure = actorFigure(box);
      return p.x >= figure.cx - figure.halfSpan - 1e-9 && p.x <= figure.cx + figure.halfSpan + 1e-9 && p.y >= figure.top - 1e-9 && p.y <= figure.bottom + 1e-9;
    }
    default:
      return inBox(p, box);
  }
}

/** Where a path leaves a shape's outline: the point on `prev`→`end` where the outline is crossed, nearest `end`. */
export function fitEdgeEnd(shape: NodeShape | null, box: ShapeBox, end: Point, prev: Point): Point {
  if (!shape || shape === 'rect' || shape === 'participant' || shape === 'class') return end;
  const endInside = containsPoint(shape, box, end);
  const SAMPLES = 64;
  for (let step = 1; step <= SAMPLES; step += 1) {
    const t = step / SAMPLES;
    const p = { x: end.x + (prev.x - end.x) * t, y: end.y + (prev.y - end.y) * t };
    const inside = containsPoint(shape, box, p);
    if (inside !== endInside) {
      // Bisect between the last point with the same state and this one.
      let lo = (step - 1) / SAMPLES;
      let hi = t;
      for (let i = 0; i < 40; i += 1) {
        const mid = (lo + hi) / 2;
        const q = { x: end.x + (prev.x - end.x) * mid, y: end.y + (prev.y - end.y) * mid };
        if (containsPoint(shape, box, q) === endInside) lo = mid;
        else hi = mid;
      }
      // Return the side of the outline that is inside, so the end is on the outline and not a hair outside it.
      const onBoundary = endInside ? lo : hi;
      return { x: end.x + (prev.x - end.x) * onBoundary, y: end.y + (prev.y - end.y) * onBoundary };
    }
  }
  // The segment never reaches the outline (the end sits beside a corner, say): aim from the centre at the previous point.
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const dir = { x: prev.x - cx, y: prev.y - cy };
  const len = Math.hypot(dir.x, dir.y) || 1;
  const unit = { x: dir.x / len, y: dir.y / len };
  let lo = 0;
  let hi = Math.hypot(box.width, box.height);
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    if (containsPoint(shape, box, { x: cx + unit.x * mid, y: cy + unit.y * mid })) lo = mid;
    else hi = mid;
  }
  return { x: cx + unit.x * lo, y: cy + unit.y * lo };
}

function polylinePath(points: Point[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
}

/**
 * The routed path with each end moved onto the outline of the node it leaves or enters. Rectangles (the default) are
 * returned unchanged, so their edges are exactly as before.
 */
export function fitRoutedEdge(
  routed: RoutedEdgePath,
  source: { shape: NodeShape | null; box: ShapeBox } | undefined,
  target: { shape: NodeShape | null; box: ShapeBox } | undefined,
): RoutedEdgePath {
  const points = routed.points;
  if (points.length < 2) return routed;
  const fitted = points.map((p) => ({ ...p }));
  let changed = false;
  if (source?.shape && source.shape !== 'rect') {
    const next = fitEdgeEnd(source.shape, source.box, fitted[0]!, fitted[1]!);
    if (next.x !== fitted[0]!.x || next.y !== fitted[0]!.y) changed = true;
    fitted[0] = next;
  }
  const last = fitted.length - 1;
  if (target?.shape && target.shape !== 'rect') {
    const next = fitEdgeEnd(target.shape, target.box, fitted[last]!, fitted[last - 1]!);
    if (next.x !== fitted[last]!.x || next.y !== fitted[last]!.y) changed = true;
    fitted[last] = next;
  }
  if (!changed) return routed;
  return { ...routed, path: polylinePath(fitted), points: fitted };
}

/** Class members, split into their compartments. */
export function classSections(node: IRNode): { fields: string[]; methods: string[] } {
  return { fields: node.fields ?? [], methods: node.methods ?? [] };
}

/** The box a node of this shape needs, from the size its label alone would take. */
export function shapeSize(node: IRNode): { width: number; height: number } {
  const label = node.label ?? node.name;
  const base = nodeSize(label);
  const text = nodeLabelLayout(label);
  // What actually sits in a centred shape: the icon and the label. Shapes that cut into their box are sized from
  // this, not from the rectangle's minimum width, which would make them far larger than their words.
  const contentW = ICON_SIZE + 6 + text.textWidth;
  const contentH = Math.max(ICON_SIZE, text.textHeight);
  switch (node.shape) {
    case 'cylinder':
      return { width: base.width, height: base.height + 10 };
    case 'queue':
      return { width: base.width + 10, height: base.height };
    case 'document':
      return { width: base.width, height: base.height + 10 };
    case 'diamond':
      // A w by h block fits a rhombus when w/W + h/H <= 1, so twice each side fits with no spare corners.
      return { width: Math.max(110, Math.ceil(contentW * 2) + 8), height: Math.max(64, Math.ceil(contentH * 2) + 12) };
    case 'circle': {
      const d = Math.max(72, Math.ceil(Math.hypot(contentW, contentH)) + 20);
      return { width: d, height: d };
    }
    case 'hexagon':
      return { width: Math.ceil(base.width * 1.15), height: base.height + 6 };
    case 'cloud':
      return { width: Math.ceil(base.width * 1.25), height: Math.ceil(base.height * 1.8) };
    case 'actor':
      return {
        width: Math.max(90, Math.ceil(text.textWidth + 24)),
        height: ACTOR_FIGURE_HEIGHT + ACTOR_LABEL_GAP + Math.ceil(text.textHeight) + 10,
      };
    case 'class': {
      const { fields, methods } = classSections(node);
      const name = measureText(label, CLASS_NAME_FONT).width * 1.1 + 40;
      const members = [...fields, ...methods].map((line) => measureText(line, CLASS_MEMBER_FONT).width + 24);
      const width = Math.max(160, Math.ceil(name), Math.ceil(Math.max(0, ...members)));
      const hasMembers = fields.length + methods.length > 0;
      if (!hasMembers) return { width, height: Math.max(44, base.height) };
      const fieldsH = fields.length ? fields.length * CLASS_ROW_HEIGHT + 8 : 0;
      const methodsH = methods.length ? methods.length * CLASS_ROW_HEIGHT + 8 : 0;
      return { width, height: CLASS_HEADER_HEIGHT + fieldsH + methodsH };
    }
    default:
      return base;
  }
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Outline path (and detail paths) for a shape. The outline is filled and stroked; details are stroked only. */
export function outlinePaths(shape: NodeShape | null, box: ShapeBox): { outline: string; details: string[]; rx: number } {
  const { x, y, width: w, height: h } = box;
  const cx = x + w / 2;
  const cy = y + h / 2;
  switch (shape) {
    case 'rounded': {
      const r = Math.min(w, h) / 2;
      return { outline: rectPath(x, y, w, h, r), details: [], rx: r };
    }
    case 'cylinder': {
      const ry = cylinderCapRy(h);
      const outline = `M ${x} ${y + ry} A ${w / 2} ${ry} 0 0 1 ${x + w} ${y + ry} L ${x + w} ${y + h - ry} A ${w / 2} ${ry} 0 0 1 ${x} ${y + h - ry} Z`;
      const top = `M ${x} ${y + ry} A ${w / 2} ${ry} 0 1 0 ${x + w} ${y + ry} A ${w / 2} ${ry} 0 1 0 ${x} ${y + ry} Z`;
      return { outline, details: [top], rx: 8 };
    }
    case 'queue': {
      const rx = queueCapRx(w);
      const outline = `M ${x + rx} ${y} L ${x + w - rx} ${y} A ${rx} ${h / 2} 0 0 1 ${x + w - rx} ${y + h} L ${x + rx} ${y + h} A ${rx} ${h / 2} 0 0 1 ${x + rx} ${y} Z`;
      const left = `M ${x + rx} ${y} A ${rx} ${h / 2} 0 0 0 ${x + rx} ${y + h}`;
      return { outline, details: [left], rx: 8 };
    }
    case 'document': {
      const steps = 32;
      const pts: Point[] = [{ x, y }, { x: x + w, y }];
      for (let i = 0; i <= steps; i += 1) {
        const px = x + w - (w * i) / steps;
        pts.push({ x: px, y: documentBottom(box, px) });
      }
      return { outline: polylinePath(pts) + ' Z', details: [], rx: 8 };
    }
    case 'cloud': {
      const steps = 96;
      const pts: Point[] = [];
      for (let i = 0; i < steps; i += 1) {
        const theta = -Math.PI + (2 * Math.PI * i) / steps;
        const r = cloudRadius(theta);
        pts.push({ x: cx + (w / 2) * r * Math.cos(theta), y: cy + (h / 2) * r * Math.sin(theta) });
      }
      return { outline: polylinePath(pts) + ' Z', details: [], rx: 8 };
    }
    case 'diamond':
      return { outline: polylinePath([{ x: cx, y }, { x: x + w, y: cy }, { x: cx, y: y + h }, { x, y: cy }]) + ' Z', details: [], rx: 0 };
    case 'hexagon':
      return { outline: polylinePath(hexVertices(box)) + ' Z', details: [], rx: 0 };
    case 'circle':
      return { outline: ellipsePath(cx, cy, w / 2, h / 2), details: [], rx: 0 };
    case 'actor': {
      const f = actorFigure(box);
      const head = ellipsePath(f.cx, f.headY, f.headR, f.headR);
      const bodyTop = f.headY + f.headR;
      const details = [
        `M ${f.cx} ${bodyTop} L ${f.cx} ${bodyTop + 14}`,
        `M ${f.cx - f.halfSpan} ${bodyTop + 6} L ${f.cx + f.halfSpan} ${bodyTop + 6}`,
        `M ${f.cx} ${bodyTop + 14} L ${f.cx - 8} ${f.bottom}`,
        `M ${f.cx} ${bodyTop + 14} L ${f.cx + 8} ${f.bottom}`,
      ];
      return { outline: head, details, rx: 0 };
    }
    default:
      return { outline: rectPath(x, y, w, h, 8), details: [], rx: 8 };
  }
}

function rectPath(x: number, y: number, w: number, h: number, r: number): string {
  if (r <= 0) return `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`;
  return `M ${x + r} ${y} L ${x + w - r} ${y} A ${r} ${r} 0 0 1 ${x + w} ${y + r} L ${x + w} ${y + h - r} A ${r} ${r} 0 0 1 ${x + w - r} ${y + h} L ${x + r} ${y + h} A ${r} ${r} 0 0 1 ${x} ${y + h - r} L ${x} ${y + r} A ${r} ${r} 0 0 1 ${x + r} ${y} Z`;
}

function ellipsePath(cx: number, cy: number, rx: number, ry: number): string {
  return `M ${cx - rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`;
}

export interface NodeMarkupOptions {
  palette: ColorPalette;
  iconColor?: string;
  selected: boolean;
  selectionRing: string;
  /** The node's own colour, for the class header band. */
  color: ColorName | null;
}

/** The SVG for one node: outline, icon, label or class compartments. Same markup on the canvas and in exports. */
export function nodeMarkup(node: IRNode, rect: LayoutRect, opts: NodeMarkupOptions): string {
  const pal = opts.palette;
  const stroke = opts.selected ? opts.selectionRing : pal.nodeBorder;
  const strokeWidth = opts.selected ? 2 : 1;
  const label = node.label ?? node.name;
  const icon = getIcon(node.icon);
  const iconPaths = icon.paths.join('');
  const iconColor = opts.iconColor ?? pal.nodeIcon;
  const head = `<g data-id="${esc(node.id)}" data-kind="node">`;

  if (node.shape === 'class') return head + classMarkup(node, rect, opts) + '</g>';

  if (node.shape === 'actor') {
    const labelBox = nodeLabelLayout(label);
    const cx = rect.x + rect.width / 2;
    const labelTop = rect.y + ACTOR_FIGURE_HEIGHT + ACTOR_LABEL_GAP;
    const lines = labelBox.lines
      .map((line, index) => `<tspan x="${cx}" dy="${index === 0 ? 0 : labelBox.lineHeight}">${esc(line)}</tspan>`)
      .join('');
    const parts = outlinePaths('actor', rect);
    return (
      head +
      `<path d="${parts.outline}" fill="${pal.nodeFill}" stroke="${stroke}" stroke-width="${strokeWidth}" />` +
      parts.details.map((d) => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" />`).join('') +
      `<text x="${cx}" y="${labelTop + labelBox.fontSize}" text-anchor="middle" fill="${pal.nodeLabel}" font-size="${labelBox.fontSize}" font-family="Inter, sans-serif" font-weight="500">${lines}</text>` +
      '</g>'
    );
  }

  const parts = outlinePaths(node.shape ?? 'rect', rect);
  const labelBox = nodeLabelLayout(label);
  const centred = CENTRED_SHAPES.has(node.shape ?? 'rect');
  const cy = rect.y + rect.height / 2;
  // Centred shapes centre the icon and label as one block; the others keep the icon at the left edge.
  const blockLeft = centred ? rect.x + rect.width / 2 - (ICON_SIZE + 6 + labelBox.textWidth) / 2 : rect.x + 8;
  const iconX = blockLeft;
  const textX = blockLeft + ICON_SIZE + 6;
  const iconY = cy - ICON_SIZE / 2;
  const textY = cy - labelBox.textHeight / 2 + labelBox.fontSize * NODE_BASELINE_CENTER_FACTOR;

  const body =
    node.shape === 'rounded' || node.shape === 'rect' || node.shape === 'participant' || !node.shape
      ? `<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" rx="${node.shape === 'rounded' ? parts.rx : 8}" ry="${node.shape === 'rounded' ? parts.rx : 8}" fill="${pal.nodeFill}" stroke="${stroke}" stroke-width="${strokeWidth}" />`
      : `<path d="${parts.outline}" fill="${pal.nodeFill}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round" />`;
  const details = parts.details
    .map((d) => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" />`)
    .join('');
  const lines = labelBox.lines
    .map((line, index) => `<tspan x="${textX}" dy="${index === 0 ? 0 : labelBox.lineHeight}">${esc(line)}</tspan>`)
    .join('');
  return (
    head +
    body +
    details +
    `<g transform="translate(${iconX}, ${iconY})"><svg width="${ICON_SIZE}" height="${ICON_SIZE}" viewBox="${icon.viewBox}" fill="none" stroke="${iconColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${iconPaths}</svg></g>` +
    `<text x="${textX}" y="${textY}" fill="${pal.nodeLabel}" font-size="${labelBox.fontSize}" font-family="Inter, sans-serif" font-weight="500">${lines}</text>` +
    '</g>'
  );
}

function classMarkup(node: IRNode, rect: LayoutRect, opts: NodeMarkupOptions): string {
  const pal = opts.palette;
  const stroke = opts.selected ? opts.selectionRing : pal.nodeBorder;
  const strokeWidth = opts.selected ? 2 : 1;
  const { fields, methods } = classSections(node);
  const hasMembers = fields.length + methods.length > 0;
  const headerH = hasMembers ? CLASS_HEADER_HEIGHT : rect.height;
  const icon = getIcon(node.icon);
  const label = node.label ?? node.name;
  const lines: string[] = [];
  lines.push(
    `<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" rx="4" ry="4" fill="${pal.nodeFill}" stroke="${stroke}" stroke-width="${strokeWidth}" />`,
  );
  lines.push(
    `<g transform="translate(${rect.x + 8}, ${rect.y + (headerH - ICON_SIZE) / 2})"><svg width="${ICON_SIZE}" height="${ICON_SIZE}" viewBox="${icon.viewBox}" fill="none" stroke="${pal.nodeIcon}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon.paths.join('')}</svg></g>`,
  );
  lines.push(
    `<text x="${rect.x + 8 + ICON_SIZE + 6}" y="${rect.y + headerH / 2}" dominant-baseline="middle" fill="${pal.nodeLabel}" font-size="${CLASS_NAME_FONT}" font-family="Inter, sans-serif" font-weight="600">${esc(label)}</text>`,
  );
  if (hasMembers) {
    let top = rect.y + headerH;
    lines.push(`<path d="M ${rect.x} ${top} L ${rect.x + rect.width} ${top}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" />`);
    const section = (rows: string[]) => {
      if (!rows.length) return;
      const sectionTop = top;
      rows.forEach((row, index) => {
        const y = sectionTop + 4 + index * CLASS_ROW_HEIGHT + CLASS_ROW_HEIGHT / 2;
        lines.push(
          `<text x="${rect.x + 10}" y="${y}" dominant-baseline="middle" fill="${pal.nodeLabel}" font-size="${CLASS_MEMBER_FONT}" font-family="Inter, sans-serif">${esc(row)}</text>`,
        );
      });
      top += rows.length * CLASS_ROW_HEIGHT + 8;
      if (top < rect.y + rect.height - 1) {
        lines.push(`<path d="M ${rect.x} ${top} L ${rect.x + rect.width} ${top}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" />`);
      }
    };
    section(fields);
    section(methods);
  }
  return lines.join('');
}

/** The rectangle inside which the label must sit (used by tests and by callers that need the text area). */
export function labelArea(shape: NodeShape | null, box: ShapeBox): LayoutRect {
  const { x, y, width: w, height: h } = box;
  switch (shape) {
    case 'diamond':
      return { x: x + w / 4, y: y + h / 4, width: w / 2, height: h / 2 };
    case 'circle':
      return { x: x + w * 0.15, y: y + h * 0.15, width: w * 0.7, height: h * 0.7 };
    case 'hexagon': {
      const i = hexInset(w);
      return { x: x + i, y, width: w - 2 * i, height: h };
    }
    case 'cloud':
      return { x: x + w * 0.2, y: y + h * 0.2, width: w * 0.6, height: h * 0.6 };
    case 'actor':
      return { x, y: y + ACTOR_FIGURE_HEIGHT, width: w, height: h - ACTOR_FIGURE_HEIGHT };
    default:
      return { x, y, width: w, height: h };
  }
}
