/**
 * Selection on the canvas: what a click, a shift-click, a marquee and Escape do. Pure, so the rules are tested apart from
 * the pointer events. Ids are element or board ids; the tree is a Codesign board's root element.
 */
import type { DesignElement } from '@/lib/codesign/types';
import type { Rect } from './viewport';

/** A plain click replaces the selection; shift-click adds or removes the item. A click on nothing clears it. */
export function toggleSelection(current: string[], id: string | null, shift: boolean): string[] {
  if (id === null) return [];
  if (!shift) return [id];
  return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
}

/** Items inside a marquee. `enclosed` takes what it fully covers; `touched` takes anything it crosses. */
export function marqueeHits(drag: Rect, items: Array<{ id: string; box: Rect }>, mode: 'enclosed' | 'touched'): string[] {
  const left = Math.min(drag.x, drag.x + drag.w);
  const right = Math.max(drag.x, drag.x + drag.w);
  const top = Math.min(drag.y, drag.y + drag.h);
  const bottom = Math.max(drag.y, drag.y + drag.h);
  return items
    .filter(({ box }) => {
      if (mode === 'enclosed') return box.x >= left && box.y >= top && box.x + box.w <= right && box.y + box.h <= bottom;
      return box.x <= right && box.x + box.w >= left && box.y <= bottom && box.y + box.h >= top;
    })
    .map(({ id }) => id);
}

/** The ids from the root down to `id`, both included, for the breadcrumbs. Null when `id` is not in the tree. */
export function ancestorsOf(root: DesignElement, id: string): string[] | null {
  if (root.id === id) return [root.id];
  for (const child of root.children) {
    if (!('id' in child)) continue;
    const below = ancestorsOf(child, id);
    if (below) return [root.id, ...below];
  }
  return null;
}

/** Escape goes up one level: the parent of `id`, or null when `id` is the root or not in the tree. */
export function levelUp(root: DesignElement, id: string): string | null {
  const path = ancestorsOf(root, id);
  if (!path || path.length < 2) return null;
  return path[path.length - 2] ?? null;
}
