/**
 * The operations that turn `now` back into `before`, for the boards and tokens of a design. A repair round that made the
 * faults worse is taken back this way, not with an undo: an undo removes the whole History step, which for a request also
 * holds the work the person asked for.
 */
import type { Board, Design, DesignOp, Token } from '../types';

function sameBoard(a: Board, b: Board): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function restoreOps(before: Design, now: Design): DesignOp[] {
  const ops: DesignOp[] = [];
  const beforeIds = new Set(before.boards.map((b) => b.id));
  for (const board of now.boards) if (!beforeIds.has(board.id)) ops.push({ op: 'board.remove', board: board.id });
  before.boards.forEach((board, index) => {
    const current = now.boards.find((b) => b.id === board.id);
    if (current && sameBoard(current, board)) return;
    // A board that changed is put back whole: its contents are not one operation, so it is removed and added again at its place.
    if (current) ops.push({ op: 'board.remove', board: board.id });
    ops.push({ op: 'board.add', board, index });
  });
  const beforeTokens = new Map(before.tokens.map((t) => [t.name, t]));
  for (const token of now.tokens) if (!beforeTokens.has(token.name)) ops.push({ op: 'token.remove', name: token.name });
  for (const token of before.tokens) {
    const current = now.tokens.find((t: Token) => t.name === token.name);
    if (!current || JSON.stringify(current) !== JSON.stringify(token)) ops.push({ op: 'token.put', token });
  }
  return ops;
}
