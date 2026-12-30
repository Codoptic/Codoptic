/** Rules about where the words sit on the board: too close to its edge, and how much of a poster or social picture is used. */
import type { Board, Finding } from '../types';
import { advice, label, measuredVisits, round, textOf, TEXT_TAGS, type Ctx } from './context';

/** The margin text should keep from the edge: about 3% of the shorter side, never under 16 px. */
export function edgeMargin(board: Board): number {
  return Math.max(16, 0.03 * Math.min(board.w, board.h));
}

/** Text whose box runs into the margin is advice: a bleed can be intended, so it is never a fault. */
export function edge(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    if (board.fluid) continue;
    const m = edgeMargin(board);
    for (const { visit, box } of measuredVisits(ctx, board)) {
      if (!TEXT_TAGS.has(visit.el.tag) || !textOf(visit.el) || box.w <= 0) continue;
      const near = box.x < m || box.y < m || box.x + box.w > board.w - m || box.y + box.h > board.h - m;
      const inside = box.x >= 0 && box.y >= 0 && box.x + box.w <= board.w && box.y + box.h <= board.h;
      if (near && inside) {
        out.push(advice(board, 'edge', `${label(visit.el)} sits ${round(Math.min(box.x, box.y, board.w - box.x - box.w, board.h - box.y - box.h))} px from the board's edge; keep words at least ${round(m)} px in.`, visit.el.id));
      }
    }
  }
  return out;
}
