/**
 * Snapping and distances while a box moves: edges and centres line up with other boxes, the grid rounds, and the gap to
 * the nearest neighbour is shown. Pure geometry; the canvas draws the guides and labels it returns.
 */
import type { Rect } from './viewport';

export interface Guide { axis: 'x' | 'y'; at: number; from: number; to: number }
export interface Snapped { dx: number; dy: number; guides: Guide[]; gaps?: Gap[] }
export interface Gap { side: 'left' | 'right' | 'above' | 'below'; px: number }

export function snapToGrid(value: number, step: number): number {
  return Math.round(value / step) * step;
}

/** The nearest offset, within `threshold`, that lines one of the moving box's lines up with a line of another box. */
export function snapMove(moving: Rect, others: Rect[], threshold: number): Snapped {
  const movingX = [moving.x, moving.x + moving.w / 2, moving.x + moving.w];
  const movingY = [moving.y, moving.y + moving.h / 2, moving.y + moving.h];
  let bestX: { delta: number; other: Rect } | null = null;
  let bestY: { delta: number; other: Rect } | null = null;
  for (const other of others) {
    for (const mx of movingX) {
      for (const ox of [other.x, other.x + other.w / 2, other.x + other.w]) {
        const delta = ox - mx;
        if (Math.abs(delta) <= threshold && (!bestX || Math.abs(delta) < Math.abs(bestX.delta))) bestX = { delta, other };
      }
    }
    for (const my of movingY) {
      for (const oy of [other.y, other.y + other.h / 2, other.y + other.h]) {
        const delta = oy - my;
        if (Math.abs(delta) <= threshold && (!bestY || Math.abs(delta) < Math.abs(bestY.delta))) bestY = { delta, other };
      }
    }
  }
  const dx = bestX?.delta ?? 0;
  const dy = bestY?.delta ?? 0;
  const snapped = { x: moving.x + dx, y: moving.y + dy, w: moving.w, h: moving.h };
  const guides: Guide[] = [];
  if (bestX) guides.push(guideFor('x', snapped, bestX.other));
  if (bestY) guides.push(guideFor('y', snapped, bestY.other));
  return { dx, dy, guides };
}

function guideFor(axis: 'x' | 'y', a: Rect, b: Rect): Guide {
  if (axis === 'x') return { axis, at: lineOf(a, b, 'x'), from: Math.min(a.y, b.y), to: Math.max(a.y + a.h, b.y + b.h) };
  return { axis, at: lineOf(a, b, 'y'), from: Math.min(a.x, b.x), to: Math.max(a.x + a.w, b.x + b.w) };
}

/** The shared line for a guide: the first of the moving box's edges or centre that sits on the other box. */
function lineOf(a: Rect, b: Rect, axis: 'x' | 'y'): number {
  const start = axis === 'x' ? a.x : a.y;
  const size = axis === 'x' ? a.w : a.h;
  const otherStart = axis === 'x' ? b.x : b.y;
  const otherSize = axis === 'x' ? b.w : b.h;
  const candidates = [start, start + size / 2, start + size];
  const targets = [otherStart, otherStart + otherSize / 2, otherStart + otherSize];
  for (const c of candidates) if (targets.some((t) => Math.abs(t - c) < 1e-9)) return c;
  return start;
}

/** Gaps to the nearest box on each side that overlaps the moving box on the other axis. */
export function gapsTo(moving: Rect, others: Rect[]): Gap[] {
  const gaps: Gap[] = [];
  const overlapsY = (o: Rect) => o.y < moving.y + moving.h && o.y + o.h > moving.y;
  const overlapsX = (o: Rect) => o.x < moving.x + moving.w && o.x + o.w > moving.x;
  const nearest = (side: Gap['side'], list: Rect[], px: (o: Rect) => number) => {
    const values = list.map(px).filter((v) => v >= 0);
    if (values.length) gaps.push({ side, px: Math.min(...values) });
  };
  nearest('left', others.filter(overlapsY), (o) => moving.x - (o.x + o.w));
  nearest('right', others.filter(overlapsY), (o) => o.x - (moving.x + moving.w));
  nearest('above', others.filter(overlapsX), (o) => moving.y - (o.y + o.h));
  nearest('below', others.filter(overlapsX), (o) => o.y - (moving.y + moving.h));
  return gaps.slice(0, 4);
}

/**
 * Equal spacing: a move that puts the box the same distance from a neighbour as two neighbours are apart snaps to it. Only boxes
 * in the same row (or column) count. They are sorted and each is compared with the next, so a move costs a sort, not every pair.
 */
export function snapSpacing(moving: Rect, others: Rect[], threshold: number): { dx: number; dy: number; gaps: Gap[] } {
  let bestX: { delta: number } | null = null;
  let bestY: { delta: number } | null = null;
  const inRow = others.filter((o) => o.y < moving.y + moving.h && o.y + o.h > moving.y).sort((p, q) => p.x - q.x);
  const inCol = others.filter((o) => o.x < moving.x + moving.w && o.x + o.w > moving.x).sort((p, q) => p.y - q.y);
  for (let i = 0; i + 1 < inRow.length; i += 1) {
    const a = inRow[i]!;
    const b = inRow[i + 1]!;
    const d = b.x - (a.x + a.w);
    if (d <= 0) continue;
    const between = d > moving.w ? [a.x + a.w + (d - moving.w) / 2] : [];
    for (const x of [b.x + b.w + d, a.x - d - moving.w, ...between]) {
      const delta = x - moving.x;
      if (Math.abs(delta) <= threshold && (!bestX || Math.abs(delta) < Math.abs(bestX.delta))) bestX = { delta };
    }
  }
  for (let i = 0; i + 1 < inCol.length; i += 1) {
    const a = inCol[i]!;
    const b = inCol[i + 1]!;
    const d = b.y - (a.y + a.h);
    if (d <= 0) continue;
    const between = d > moving.h ? [a.y + a.h + (d - moving.h) / 2] : [];
    for (const y of [b.y + b.h + d, a.y - d - moving.h, ...between]) {
      const delta = y - moving.y;
      if (Math.abs(delta) <= threshold && (!bestY || Math.abs(delta) < Math.abs(bestY.delta))) bestY = { delta };
    }
  }
  const dx = bestX?.delta ?? 0;
  const dy = bestY?.delta ?? 0;
  const placed = { x: moving.x + dx, y: moving.y + dy, w: moving.w, h: moving.h };
  const gaps = gapsTo(placed, others).filter((g) => (bestX && (g.side === 'left' || g.side === 'right')) || (bestY && (g.side === 'above' || g.side === 'below')));
  return { dx, dy, gaps };
}

/**
 * The centre of the gap a label measures: the middle of the space between the box and its neighbour on that side, and the
 * middle of the box on the other axis. Used to put each label in its own gap.
 */
export function gapCentre(box: Rect, gap: Gap): { x: number; y: number } {
  const midX = box.x + box.w / 2;
  const midY = box.y + box.h / 2;
  switch (gap.side) {
    case 'left': return { x: box.x - gap.px / 2, y: midY };
    case 'right': return { x: box.x + box.w + gap.px / 2, y: midY };
    case 'above': return { x: midX, y: box.y - gap.px / 2 };
    case 'below': return { x: midX, y: box.y + box.h + gap.px / 2 };
  }
}

/**
 * Edge, centre and equal-spacing snapping together, for one moving box. Equal spacing only fills an axis where no edge or centre
 * line snapped: an exact edge alignment (a guide on that axis) is kept as it is.
 */
export function snapAll(moving: Rect, others: Rect[], threshold: number): Snapped & { gaps: Gap[] } {
  const edges = snapMove(moving, others, threshold);
  const snappedX = edges.guides.some((g) => g.axis === 'x');
  const snappedY = edges.guides.some((g) => g.axis === 'y');
  const spacing = snapSpacing({ ...moving, x: moving.x + edges.dx, y: moving.y + edges.dy }, others, threshold);
  const dx = snappedX ? edges.dx : edges.dx + spacing.dx;
  const dy = snappedY ? edges.dy : edges.dy + spacing.dy;
  const placed = { x: moving.x + dx, y: moving.y + dy, w: moving.w, h: moving.h };
  return { dx, dy, guides: edges.guides, gaps: gapsTo(placed, others) };
}
