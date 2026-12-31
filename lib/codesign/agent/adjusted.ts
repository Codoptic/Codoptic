/**
 * Which boards a request changed, after making them, in a way that drawing them again from their layout would lose. A redraw reads
 * the words of the layout's text slots from the board and takes everything else from the record of how it was filled, so a colour,
 * a moved or added element, or a picture placed later would be gone. Those boards are left as they are and the model is asked instead.
 */
import { findLayout } from '../layouts';
import type { Board, Design, DesignElement, DesignOp, HistoryEntry } from '../types';

/** Changes of size and spacing alone are attempts to make the words fit, which is what the layout repair does better. */
const FITTING = /^(?:font-size|line-height|letter-spacing|(?:row-|column-)?gap|(?:min-|max-)?(?:width|height)|(?:padding|margin)(?:-\w+)*)$/;

const MAKING = new Set<DesignOp['op']>(['board.add', 'board.remove', 'board.set']);

function elementOf(el: DesignElement, id: string): DesignElement | undefined {
  if (el.id === id) return el;
  for (const child of el.children) {
    const hit = 'tag' in child ? elementOf(child, id) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

function survivesRedraw(op: DesignOp, board: Board | undefined): boolean {
  if (op.op === 'style') return Object.keys(op.set).every((name) => FITTING.test(name));
  if (op.op !== 'text' || !board?.fill) return false;
  const name = elementOf(board.root, op.id)?.name;
  return Boolean(name && findLayout(board.fill.layout)?.slots.some((slot) => slot.kind === 'text' && slot.name === name));
}

export function adjustedBoardIds(entries: HistoryEntry[], design: Pick<Design, 'boards'>): Set<string> {
  const ids = new Set<string>();
  for (const op of entries.flatMap((entry) => entry.ops)) {
    if (!('board' in op) || typeof op.board !== 'string' || MAKING.has(op.op)) continue;
    const { board } = op;
    if (!survivesRedraw(op, design.boards.find((item) => item.id === board))) ids.add(board);
  }
  return ids;
}
