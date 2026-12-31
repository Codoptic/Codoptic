/**
 * Which boards a request changed after it made them. A board made and then adjusted in the same request (its words, its style,
 * a picture placed in it) holds the person's deliberate work, so the layout repair must not draw it again from its layout.
 * Making a board (adding it, or switching its layout) is not an adjustment: those steps are the layout's own work.
 */
import type { HistoryEntry } from '../types';

const MAKING = new Set(['board.add', 'board.remove']);

export function adjustedBoardIds(entries: HistoryEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    for (const op of entry.ops) {
      if (MAKING.has(op.op)) continue;
      const board = (op as { board?: unknown }).board;
      if (typeof board === 'string') ids.add(board);
    }
  }
  return ids;
}
