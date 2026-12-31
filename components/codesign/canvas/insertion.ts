/**
 * Where a dragged element would land in a row or column, drawn as a line between its neighbours. Pure: board pixels in,
 * a rectangle out. The line is thin and sits in the gap before the target sibling, or after the last one.
 */

export interface Slot { x: number; y: number; w: number; h: number }
export interface InsertLine { x: number; y: number; w: number; h: number }

/** Thickness of the line, in board pixels. */
export const LINE = 3;

/**
 * The line for inserting at `index` among `siblings` (the dragged element left out). In a row it is a vertical line; in a
 * column, a horizontal one. Returns null when there are no siblings to sit beside.
 */
export function insertionLine(siblings: Slot[], index: number, horizontal: boolean): InsertLine | null {
  if (siblings.length === 0) return null;
  const i = Math.max(0, Math.min(siblings.length, index));
  if (horizontal) {
    if (i < siblings.length) {
      const s = siblings[i]!;
      return { x: s.x - LINE / 2, y: s.y, w: LINE, h: s.h };
    }
    const last = siblings[siblings.length - 1]!;
    return { x: last.x + last.w - LINE / 2, y: last.y, w: LINE, h: last.h };
  }
  if (i < siblings.length) {
    const s = siblings[i]!;
    return { x: s.x, y: s.y - LINE / 2, w: s.w, h: LINE };
  }
  const last = siblings[siblings.length - 1]!;
  return { x: last.x, y: last.y + last.h - LINE / 2, w: last.w, h: LINE };
}
