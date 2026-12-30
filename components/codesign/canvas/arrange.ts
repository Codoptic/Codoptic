/**
 * Arranging boards: align, distribute, nudge, resize and duplicate. Each returns the operations to send, so the same change
 * is shown at once and recorded for undo. Pure.
 */
import type { Board, DesignElement, DesignOp } from '@/lib/codesign/types';

export type AlignMode = 'left' | 'centre-x' | 'right' | 'top' | 'centre-y' | 'bottom';
export const MIN_BOARD = 40;

export function alignOps(boards: Board[], mode: AlignMode): DesignOp[] {
  if (boards.length < 2) return [];
  const left = Math.min(...boards.map((b) => b.x));
  const right = Math.max(...boards.map((b) => b.x + b.w));
  const top = Math.min(...boards.map((b) => b.y));
  const bottom = Math.max(...boards.map((b) => b.y + b.h));
  const ops: DesignOp[] = [];
  for (const b of boards) {
    let set: Partial<Board> | null = null;
    if (mode === 'left') set = b.x === left ? null : { x: left };
    if (mode === 'right') set = b.x + b.w === right ? null : { x: right - b.w };
    if (mode === 'centre-x') set = { x: Math.round((left + right) / 2 - b.w / 2) };
    if (mode === 'top') set = b.y === top ? null : { y: top };
    if (mode === 'bottom') set = b.y + b.h === bottom ? null : { y: bottom - b.h };
    if (mode === 'centre-y') set = { y: Math.round((top + bottom) / 2 - b.h / 2) };
    // Only what really changes: a board already in place gets no operation, so undo history stays clean.
    const changed = set ? Object.fromEntries(Object.entries(set).filter(([k, v]) => b[k as keyof Board] !== v)) : {};
    if (Object.keys(changed).length) ops.push({ op: 'board.set', board: b.id, set: changed as Partial<Board> });
  }
  return ops;
}

/** Spaces the boards so the gap between each pair is the same. The first and last stay where they are. */
export function distributeOps(boards: Board[], axis: 'x' | 'y'): DesignOp[] {
  if (boards.length < 3) return [];
  const size = axis === 'x' ? 'w' : 'h';
  const sorted = [...boards].sort((a, b) => a[axis] - b[axis]);
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const total = last[axis] + last[size] - first[axis];
  const used = sorted.reduce((sum, b) => sum + b[size], 0);
  const gap = (total - used) / (sorted.length - 1);
  const ops: DesignOp[] = [];
  let cursor = first[axis] + first[size] + gap;
  for (const b of sorted.slice(1, -1)) {
    const at = Math.round(cursor);
    if (at !== b[axis]) ops.push({ op: 'board.set', board: b.id, set: { [axis]: at } });
    cursor += b[size] + gap;
  }
  return ops;
}

export function nudgeOps(board: Board, dx: number, dy: number): DesignOp[] {
  if (!dx && !dy) return [];
  return [{ op: 'board.set', board: board.id, set: { x: board.x + dx, y: board.y + dy } }];
}

/** Changes the size from the bottom-right corner, never below the minimum. */
export function resizeOps(board: Board, dw: number, dh: number): DesignOp[] {
  const w = Math.max(MIN_BOARD, Math.round(board.w + dw));
  const h = Math.max(MIN_BOARD, Math.round(board.h + dh));
  if (w === board.w && h === board.h) return [];
  return [{ op: 'board.set', board: board.id, set: { w, h } }];
}

/** A copy of a board with a new id, every element given a new id, and its name and place changed. */
export function duplicateBoard(board: Board, id: string, nextId: () => string, offset: { dx: number; dy: number }): Board {
  const copyTree = (el: DesignElement): DesignElement => ({
    ...el,
    id: nextId(),
    style: { ...el.style },
    attrs: el.attrs ? { ...el.attrs } : undefined,
    children: el.children.map((c) => ('tag' in c ? copyTree(c) : { ...c })),
  });
  return { ...board, id, name: `${board.name} copy`, x: board.x + offset.dx, y: board.y + offset.dy, root: copyTree(board.root) };
}
