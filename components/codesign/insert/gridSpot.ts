/**
 * Where the chart or table editor sits on the Mac: a popover beside the element: to its right, else its left, else under
 * or over it, and kept on the canvas. It is laid over the canvas, so the canvas never moves or shrinks. Pure, so it is tested
 * without a browser.
 */
import type { Rect } from '../canvas/resize';

export const GRID_WIDTH = 380;
const GAP = 12;
const EDGE = 8;
/** A rough height for the popover, used only to keep it on the canvas. */
const HEIGHT = 240;

export function gridSpot(anchor: Rect, room: { w: number; h: number }): { left: number; top: number } {
  const right = anchor.x + anchor.w + GAP;
  const beside = Math.min(Math.max(EDGE, anchor.y), Math.max(EDGE, room.h - EDGE - HEIGHT));
  if (right + GRID_WIDTH + EDGE <= room.w) return { left: right, top: beside };
  if (anchor.x - GRID_WIDTH - GAP >= EDGE) return { left: anchor.x - GRID_WIDTH - GAP, top: beside };
  // No room on either side: under the element, or over it, so what is being edited stays in sight.
  const left = Math.min(Math.max(EDGE, anchor.x), Math.max(EDGE, room.w - EDGE - GRID_WIDTH));
  const under = anchor.y + anchor.h + GAP;
  if (under + HEIGHT + EDGE <= room.h) return { left, top: under };
  if (anchor.y - GAP - HEIGHT >= EDGE) return { left, top: anchor.y - GAP - HEIGHT };
  return { left: Math.max(EDGE, room.w - EDGE - GRID_WIDTH), top: beside };
}
