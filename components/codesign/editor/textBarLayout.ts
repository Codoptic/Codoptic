/**
 * Where the text bar goes over a selected text element. It takes the first of four spots that covers neither the words it
 * is for nor another board: above the words, below them, then the top and the bottom of the canvas. Pure, so it is tested
 * without a browser.
 */
import type { Rect } from '../canvas/resize';

const GAP = 8;

const hits = (a: Rect, b: Rect, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

export function textBarSpot(anchor: Rect, bar: { w: number; h: number }, room: { w: number; h: number }, avoid: Rect[]): { left: number; top: number } {
  const left = Math.min(Math.max(0, anchor.x), Math.max(0, room.w - bar.w));
  const tops = [anchor.y - bar.h - GAP, anchor.y + anchor.h + GAP, GAP, room.h - bar.h - GAP];
  for (const top of tops) {
    const spot: Rect = { x: left, y: top, w: bar.w, h: bar.h };
    const inside = top >= 0 && top + bar.h <= room.h;
    if (inside && !hits(spot, anchor, 4) && !avoid.some((o) => hits(spot, o))) return { left, top };
  }
  return { left, top: Math.min(Math.max(0, tops[0]!), Math.max(0, room.h - bar.h)) };
}
