/**
 * Resizing from the eight handles, as pure rules. A handle names the edges it moves: `e` the right edge, `w` the left, `n` the
 * top, `s` the bottom. Shift keeps the proportion, Option (fromCentre) grows both sides from the centre, and nothing gets
 * smaller than four pixels.
 */
import type { DesignElement } from '@/lib/codesign/types';

export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export interface Rect { x: number; y: number; w: number; h: number }
export interface ResizeOptions { keepRatio: boolean; fromCentre: boolean }

export const MIN_SIZE = 4;

/** The rectangle after dragging `handle` by (dx, dy) in board pixels. */
export function resizeRect(start: Rect, handle: Handle, d: { dx: number; dy: number }, o: ResizeOptions): Rect {
  const sx = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0;
  const sy = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
  const k = o.fromCentre ? 2 : 1;
  let w = Math.max(MIN_SIZE, start.w + k * sx * d.dx);
  let h = Math.max(MIN_SIZE, start.h + k * sy * d.dy);
  if (o.keepRatio) {
    const rw = w / start.w;
    const rh = h / start.h;
    // A corner follows the bigger change; an edge follows its own axis.
    let s = sx && sy ? (Math.abs(rw - 1) >= Math.abs(rh - 1) ? rw : rh) : sx ? rw : rh;
    s = Math.max(s, MIN_SIZE / Math.min(start.w, start.h));
    w = start.w * s;
    h = start.h * s;
  }
  if (o.fromCentre) {
    return { x: start.x + start.w / 2 - w / 2, y: start.y + start.h / 2 - h / 2, w, h };
  }
  const x = sx < 0 ? start.x + start.w - w : o.keepRatio && !sx ? start.x + (start.w - w) / 2 : start.x;
  const y = sy < 0 ? start.y + start.h - h : o.keepRatio && !sy ? start.y + (start.h - h) / 2 : start.y;
  return { x, y, w, h };
}

/** Where one member of a selection goes when its group changes from `group` to `next`. */
export function scaleInGroup(group: Rect, next: Rect, box: Rect): Rect {
  const sx = group.w > 0 ? next.w / group.w : 1;
  const sy = group.h > 0 ? next.h / group.h : 1;
  return {
    x: next.x + (box.x - group.x) * sx,
    y: next.y + (box.y - group.y) * sy,
    w: Math.max(MIN_SIZE, box.w * sx),
    h: Math.max(MIN_SIZE, box.h * sy),
  };
}

/** The Tailwind cursor for a handle. */
export function handleCursor(handle: Handle): string {
  if (handle === 'nw' || handle === 'se') return 'nwse-resize';
  if (handle === 'ne' || handle === 'sw') return 'nesw-resize';
  if (handle === 'n' || handle === 's') return 'ns-resize';
  return 'ew-resize';
}

/** Pictures, video, vector art and circles keep their proportion unless the person says otherwise. */
export function keepsRatioByDefault(el: DesignElement): boolean {
  return ['img', 'video', 'svg'].includes(el.tag) || /^(50%|9999px)$/.test((el.style['border-radius'] ?? '').trim());
}
