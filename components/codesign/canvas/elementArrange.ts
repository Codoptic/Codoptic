/**
 * Arranging elements: align, space, group, order, duplicate and lock. Each returns the operations to send, so the change is
 * shown at once, recorded for Undo and seen by the agent. Pure, so the rules are tested without a browser.
 */
import type { Board, DesignElement, DesignOp } from '@/lib/codesign/types';
import { cloneElement, findElement, moveStyle, parentOf } from '../editor/elements';
import type { AlignMode } from './arrange';
import { inFlow } from './dragShift';
import type { Rect } from './resize';

/** An element as the canvas measured it: its box in board pixels and its style. Moving one is a translate, so a row or column keeps its place. */
export interface ArrangeItem { id: string; box: Rect; style: Record<string, string> }

/** A copy made by Duplicate of a free element lands this far down and right, so it can be seen. */
const COPY_OFFSET = 16;

const isFlex = (e: DesignElement | null) => Boolean(e && /flex|grid/.test(e.style.display ?? ''));

/** The parent of an element and its place among the parent's children (text included, as the engine counts it). */
function placeOf(root: DesignElement, id: string): { parent: DesignElement; index: number } | null {
  const parent = parentOf(root, id);
  if (!parent) return null;
  const index = parent.children.findIndex((c) => 'tag' in c && c.id === id);
  return index < 0 ? null : { parent, index };
}

function elementsOf(root: DesignElement, ids: string[]): DesignElement[] {
  return ids.map((id) => findElement(root, id)).filter((e): e is DesignElement => e !== null);
}

/**
 * Aligns the elements to one edge or middle of their group. Each moves by a translate, which does not change the flow of its row
 * or column, so the others keep their place.
 */
export function alignElementOps(boardId: string, items: ArrangeItem[], mode: AlignMode): DesignOp[] {
  if (items.length < 2) return [];
  const left = Math.min(...items.map((i) => i.box.x));
  const right = Math.max(...items.map((i) => i.box.x + i.box.w));
  const top = Math.min(...items.map((i) => i.box.y));
  const bottom = Math.max(...items.map((i) => i.box.y + i.box.h));
  const ops: DesignOp[] = [];
  for (const item of items) {
    const b = item.box;
    let dx = 0;
    let dy = 0;
    if (mode === 'left') dx = left - b.x;
    if (mode === 'right') dx = right - (b.x + b.w);
    if (mode === 'centre-x') dx = (left + right) / 2 - (b.x + b.w / 2);
    if (mode === 'top') dy = top - b.y;
    if (mode === 'bottom') dy = bottom - (b.y + b.h);
    if (mode === 'centre-y') dy = (top + bottom) / 2 - (b.y + b.h / 2);
    dx = Math.round(dx);
    dy = Math.round(dy);
    if (dx || dy) ops.push({ op: 'style', board: boardId, id: item.id, set: moveStyle(item.style, dx, dy) });
  }
  return ops;
}

/** Spaces the elements so the gap between each pair is the same. The first and last stay where they are. */
export function distributeElementOps(boardId: string, items: ArrangeItem[], axis: 'x' | 'y'): DesignOp[] {
  if (items.length < 3) return [];
  const size = axis === 'x' ? 'w' : 'h';
  const sorted = [...items].sort((a, b) => a.box[axis] - b.box[axis]);
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const total = last.box[axis] + last.box[size] - first.box[axis];
  const used = sorted.reduce((sum, i) => sum + i.box[size], 0);
  const gap = (total - used) / (sorted.length - 1);
  const ops: DesignOp[] = [];
  let cursor = first.box[axis] + first.box[size] + gap;
  for (const item of sorted.slice(1, -1)) {
    const delta = Math.round(cursor) - item.box[axis];
    if (delta) {
      const [dx, dy] = axis === 'x' ? [delta, 0] : [0, delta];
      ops.push({ op: 'style', board: boardId, id: item.id, set: moveStyle(item.style, dx, dy) });
    }
    cursor += item.box[size] + gap;
  }
  return ops;
}

/** The style a new group gets: a row keeps its row, anywhere else the group is a shrink-to-fit column. */
function groupStyle(parent: DesignElement): Record<string, string> {
  if (!isFlex(parent)) return { display: 'inline-flex', 'flex-direction': 'column' };
  const style: Record<string, string> = { display: 'flex', 'flex-direction': parent.style['flex-direction'] ?? 'row' };
  if (parent.style.gap) style.gap = parent.style.gap;
  return style;
}

/**
 * Wraps the elements in one new group, placed where the first of them was, with them in document order. Elements must share
 * one parent and none may be locked; otherwise nothing is changed.
 */
export function groupOps(board: Board, ids: string[], newId: string): DesignOp[] {
  if (ids.length < 2 || ids.includes(board.root.id)) return [];
  const places = ids.map((id) => ({ id, place: placeOf(board.root, id) }));
  if (places.some((p) => !p.place)) return [];
  const parent = places[0]!.place!.parent;
  if (places.some((p) => p.place!.parent.id !== parent.id)) return [];
  if (elementsOf(board.root, ids).some((e) => e.locked)) return [];
  const ordered = places.slice().sort((a, b) => a.place!.index - b.place!.index);
  const first = ordered[0]!.place!.index;
  const wrapper: DesignElement = { id: newId, tag: 'div', name: 'Group', style: groupStyle(parent), children: [] };
  const ops: DesignOp[] = [{ op: 'insert', board: board.id, at: { parent: parent.id, index: first }, element: wrapper }];
  ordered.forEach((p, k) => ops.push({ op: 'move', board: board.id, id: p.id, at: { parent: newId, index: k } }));
  return ops;
}

/** Takes a group apart: its children take its place, in order, and the empty group is removed. Only a group of elements. */
export function ungroupOps(board: Board, groupId: string): DesignOp[] {
  const group = findElement(board.root, groupId);
  if (!group || group.id === board.root.id || group.locked || !group.children.length) return [];
  if (group.children.some((c) => !('tag' in c))) return [];
  const kids = group.children as DesignElement[];
  if (kids.some((k) => k.locked)) return [];
  const place = placeOf(board.root, groupId);
  if (!place) return [];
  const ops: DesignOp[] = kids.map((k, i) => ({ op: 'move', board: board.id, id: k.id, at: { parent: place.parent.id, index: place.index + i } }));
  ops.push({ op: 'remove', board: board.id, id: groupId });
  return ops;
}

/**
 * Moves elements one step in their parent's stacking order: forward past the next sibling, or back past the one before. A run
 * of selected siblings moves as one block. Elements from another parent are left out.
 */
export function orderOps(board: Board, ids: string[], step: 'forward' | 'back'): DesignOp[] {
  const first = ids.map((id) => placeOf(board.root, id)).find((p) => p !== null);
  if (!first) return [];
  const parent = first.parent;
  const selected = new Set(ids.filter((id) => placeOf(board.root, id)?.parent.id === parent.id));
  const order = parent.children.map((c) => ('tag' in c ? c.id : ''));
  const ops: DesignOp[] = [];
  const swap = (i: number, j: number, id: string) => {
    ops.push({ op: 'move', board: board.id, id, at: { parent: parent.id, index: j } });
    [order[i], order[j]] = [order[j]!, order[i]!];
  };
  if (step === 'forward') {
    for (let i = order.length - 2; i >= 0; i--) if (selected.has(order[i]!) && !selected.has(order[i + 1]!)) swap(i, i + 1, order[i]!);
  } else {
    for (let i = 1; i < order.length; i++) if (selected.has(order[i]!) && !selected.has(order[i - 1]!)) swap(i, i - 1, order[i]!);
  }
  return ops;
}

/** Puts a copy of each element just after it. A free element's copy is moved along a little so both can be seen. */
export function duplicateElementOps(board: Board, ids: string[], newId: () => string): DesignOp[] {
  const places = ids
    .filter((id) => id !== board.root.id)
    .map((id) => ({ id, place: placeOf(board.root, id) }))
    .filter((p): p is { id: string; place: { parent: DesignElement; index: number } } => p.place !== null);
  // The last element first, so an insert never moves an index that is still to be used.
  places.sort((a, b) => b.place.index - a.place.index);
  const ops: DesignOp[] = [];
  for (const { id, place } of places) {
    const el = findElement(board.root, id);
    if (!el) continue;
    const copy = cloneElement(el, newId);
    if (!inFlow(place.parent, el)) copy.style = { ...copy.style, ...moveStyle(el.style, COPY_OFFSET, COPY_OFFSET) };
    ops.push({ op: 'insert', board: board.id, at: { parent: place.parent.id, index: place.index + 1 }, element: copy });
  }
  return ops;
}

/** Pasted elements step away from the ones they were copied from, as duplicates do: `step` times each paste. An element that is in
 * the flow of a flex or grid parent keeps its place, as the flow places it; one taken out of the flow (absolute, fixed) moves. */
export function offsetPasted(elements: DesignElement[], step: number, parent: DesignElement | null): DesignElement[] {
  return elements.map((el) => (inFlow(parent, el) ? el : { ...el, style: { ...el.style, ...moveStyle(el.style, step, step) } }));
}

/** Locks or unlocks each element. Elements already in that state get no change, so History stays clean. */
export function lockOps(board: Board, ids: string[], locked: boolean): DesignOp[] {
  const ops: DesignOp[] = [];
  for (const id of ids) {
    const el = findElement(board.root, id);
    if (!el || el.id === board.root.id || Boolean(el.locked) === locked) continue;
    ops.push({ op: 'props', board: board.id, id, set: { locked } });
  }
  return ops;
}

