/** Press targets on a phone or web screen must be at least 44 by 44 px. A link inside a sentence is not a target of its own. */
import type { Finding } from '../types';
import { INTERACTIVE_TAGS, TEXT_TAGS, fault, label, measuredVisits, round, type Ctx } from './context';

export const MIN_TARGET_PX = 44;

export function smallTarget(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    if (board.kind !== 'screen') continue;
    for (const { visit, box } of measuredVisits(ctx, board)) {
      const el = visit.el;
      const pressable = INTERACTIVE_TAGS.has(el.tag) || (el.interactions ?? []).some((a) => a.on === 'press');
      if (!pressable) continue;
      if (visit.ancestors.some((a) => TEXT_TAGS.has(a.tag))) continue;
      if (box.w < MIN_TARGET_PX - 0.01 || box.h < MIN_TARGET_PX - 0.01) {
        out.push(fault(board, 'small-target', `${label(el)} is ${round(box.w)} × ${round(box.h)} px to press; ${MIN_TARGET_PX} × ${MIN_TARGET_PX} is the minimum.`, el.id));
      }
    }
  }
  return out;
}
