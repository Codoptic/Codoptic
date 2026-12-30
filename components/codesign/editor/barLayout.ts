/**
 * Which buttons the floating selection bar shows for a selection, in order, with a divider between sections. Pure, so the
 * rules are tested without a browser. The bar itself only draws them and runs the matching change.
 */
import { placeBeside } from '@/components/ui/floating';
import type { Rect } from '../canvas/resize';

export type BarSlot =
  | 'align-left' | 'align-centre-x' | 'align-right' | 'align-top' | 'align-centre-y' | 'align-bottom'
  | 'distribute-x' | 'distribute-y'
  | 'group' | 'ungroup'
  | 'forward' | 'back'
  | 'rename' | 'duplicate' | 'lock' | 'delete'
  | 'divider';

export interface BarState {
  kind: 'boards' | 'elements';
  /** How many boards or elements are selected. */
  count: number;
  /** How many of the selected elements can be moved to align and space: the unlocked ones. Unused for boards. */
  alignable: number;
  /** The selection is two or more elements that share a parent. */
  canGroup: boolean;
  /** The selection is one group of elements. */
  canUngroup: boolean;
}

const ALIGN: BarSlot[] = ['align-left', 'align-centre-x', 'align-right', 'align-top', 'align-centre-y', 'align-bottom'];

/** The buttons for a selection, with a divider between each section that has any. Nothing is shown that cannot act. */
export function barSlots(s: BarState): BarSlot[] {
  const movable = s.kind === 'boards' ? s.count : s.alignable;
  const spacing: BarSlot[] = movable >= 3 ? ['distribute-x', 'distribute-y'] : [];
  const arrange: BarSlot[] = movable >= 2 ? [...ALIGN, ...spacing] : [];
  const grouping: BarSlot[] = s.kind === 'elements' ? [...(s.canGroup ? ['group' as const] : []), ...(s.canUngroup ? ['ungroup' as const] : [])] : [];
  const order: BarSlot[] = s.kind === 'elements' && s.count >= 1 ? ['forward', 'back'] : [];
  const edit: BarSlot[] = [...(s.kind === 'boards' && s.count === 1 ? ['rename' as const] : []), 'duplicate', 'lock', 'delete'];
  const sections = [arrange, grouping, order, edit].filter((part) => part.length > 0);
  return sections.flatMap((part, i) => (i === 0 ? part : (['divider', ...part] as BarSlot[])));
}

/** The smallest rectangle that holds every one of the rectangles given. */
export function unionRect(list: Rect[]): Rect {
  const left = Math.min(...list.map((r) => r.x));
  const top = Math.min(...list.map((r) => r.y));
  const right = Math.max(...list.map((r) => r.x + r.w));
  const bottom = Math.max(...list.map((r) => r.y + r.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Where the bar goes: above the selection or below it, centred on it, inside the window. It takes the side where it covers
 * nothing else on the board; when both sides cover something, it keeps to above. `bars` are other bars: one is never covered
 * while a side is free of it, or while there is room past it. Everything is in canvas pixels.
 */
export function barSpot(anchor: Rect, bar: { w: number; h: number }, room: { w: number; h: number }, others: Rect[], bars: Rect[] = []): { left: number; top: number } {
  const trigger = { left: anchor.x, top: anchor.y, bottom: anchor.y + anchor.h, width: anchor.w };
  const box = { width: bar.w, height: bar.h };
  const view = { width: room.w, height: room.h };
  const sides = [placeBeside(trigger, box, view, 'top', 'center'), placeBeside(trigger, box, view, 'bottom', 'center')];
  const clearOf = (list: Rect[]) => (p: { left: number; top: number }) => !list.some((o) => overlaps({ x: p.left, y: p.top, w: bar.w, h: bar.h }, o));
  const offBars = clearOf(bars);
  const best = sides.find((p) => offBars(p) && clearOf(others)(p)) ?? sides.find(offBars);
  if (best) return best;
  // Both sides meet another bar: stand just past it, on the same line.
  const past = bars.flatMap((b) => [{ left: b.x + b.w + 8, top: b.y }, { left: b.x - bar.w - 8, top: b.y }]);
  return past.find((p) => p.left >= 0 && p.left + bar.w <= room.w && offBars(p)) ?? sides[0]!;
}
