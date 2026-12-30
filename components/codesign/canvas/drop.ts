/**
 * Where a dragged element lands when the pointer is over a row, column, wrapped row or grid. Pure: board pixels in, the
 * container, the index among its children (the dragged element left out) and the line to draw out.
 */
import { insertionLine, type InsertLine, type Slot } from './insertion';

export interface Container extends Slot {
  id: string;
  /** A row (or a wrapped row or grid, read left to right) when true; a column when false. */
  horizontal: boolean;
  children: Array<Slot & { id: string }>;
}

export interface Drop {
  parentId: string;
  index: number;
  line: InsertLine | null;
}

function inside(c: Slot, p: { x: number; y: number }): boolean {
  return p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h;
}

/**
 * The innermost container under the pointer, and the place among its children: before the nearest child when the pointer is
 * on its first half of the flow, otherwise after it. Null when the pointer is over no container.
 */
export function dropTarget(pointer: { x: number; y: number }, containers: Container[]): Drop | null {
  let best: Container | null = null;
  for (const c of containers) {
    if (inside(c, pointer) && (!best || c.w * c.h < best.w * best.h)) best = c;
  }
  if (!best) return null;
  const kids = best.children;
  if (kids.length === 0) return { parentId: best.id, index: 0, line: null };
  let near = 0;
  let nearest = Infinity;
  kids.forEach((k, i) => {
    const d = Math.hypot(pointer.x - (k.x + k.w / 2), pointer.y - (k.y + k.h / 2));
    if (d < nearest) {
      nearest = d;
      near = i;
    }
  });
  const k = kids[near]!;
  const before = best.horizontal ? pointer.x < k.x + k.w / 2 : pointer.y < k.y + k.h / 2;
  const index = before ? near : near + 1;
  return { parentId: best.id, index, line: insertionLine(kids, index, best.horizontal) };
}
