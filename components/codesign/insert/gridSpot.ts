/**
 * Where the chart or table editor sits on the Mac: a popover beside the element, to its right, or to its left when the right
 * has no room, and kept on the canvas. It is laid over the canvas, so the canvas never moves or shrinks. Pure, so it is tested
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
  const left = right + GRID_WIDTH + EDGE <= room.w ? right : Math.max(EDGE, anchor.x - GRID_WIDTH - GAP);
  const top = Math.min(Math.max(EDGE, anchor.y), Math.max(EDGE, room.h - EDGE - HEIGHT));
  return { left, top };
}
