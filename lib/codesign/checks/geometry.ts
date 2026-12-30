/** Rules about where things are drawn: words cut off, things outside the frame, and boxes that cover each other. */
import type { Finding } from '../types';
import { MEDIA_TAGS, TEXT_TAGS, fault, label, measuredVisits, round, textOf, type Ctx, type Visit, type Box } from './context';

const TOLERANCE = 1;
/** Han, kana and Hangul characters: a line may break between any two of them. */
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/;

/** Text whose words need more room than its box: the box is smaller than its scrolling content. */
/** A word split across two lines. Its letters must never break in the middle, whatever the width. */
export function wordSplit(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    for (const { visit, box } of measuredVisits(ctx, board)) {
      // Japanese, Chinese and Korean may break between any two characters, so only Latin-script words count.
      const broken = (box.broken ?? []).filter((w) => !CJK.test(w));
      if (!textOf(visit.el) || !broken.length) continue;
      out.push(fault(board, 'word-split', `${label(visit.el)} breaks the word "${broken[0]}" across two lines.`, visit.el.id));
    }
  }
  return out;
}

export function overflow(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    for (const { visit, box } of measuredVisits(ctx, board)) {
      if (!textOf(visit.el)) continue;
      if (box.scrollW > box.w + TOLERANCE) {
        out.push(fault(board, 'overflow', `${label(visit.el)} is cut off sideways: its words need ${round(box.scrollW)} px and the box is ${round(box.w)} px wide.`, visit.el.id));
      } else if (!board.fluid && box.scrollH > box.h + TOLERANCE) {
        out.push(fault(board, 'overflow', `${label(visit.el)} is cut off at the bottom: its words need ${round(box.scrollH)} px and the box is ${round(box.h)} px high.`, visit.el.id));
      }
    }
  }
  return out;
}

/** Words that run past the edge of the card behind them. A card too short for its words cuts them off or sits them on its edge, even when the words fit their own box. */
export function clipped(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    for (const { visit, box } of measuredVisits(ctx, board)) {
      if (!textOf(visit.el) || !box.spill || box.spill <= TOLERANCE) continue;
      out.push(fault(board, 'clipped', `${label(visit.el)} runs ${round(box.spill)} px past the edge of its card, so part of it is cut off or sits on the edge. Make the card taller, or make the words shorter or smaller.`, visit.el.id));
    }
  }
  return out;
}

/** Anything drawn past the edge of its board. A fluid board may grow downwards, so only its sides count. */
export function outside(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    for (const { visit, box } of measuredVisits(ctx, board)) {
      if (visit.el === board.root) continue;
      const problem = edgeProblem(box, board.w, board.fluid ? undefined : board.h);
      if (problem) out.push(fault(board, 'outside', `${label(visit.el)} sits outside ${board.name}: ${problem}.`, visit.el.id));
    }
  }
  return out;
}

function edgeProblem(box: Box, boardW: number, boardH: number | undefined): string | undefined {
  if (box.x < -TOLERANCE) return `its left edge is at ${round(box.x)} px`;
  if (box.y < -TOLERANCE) return `its top edge is at ${round(box.y)} px`;
  if (box.x + box.w > boardW + TOLERANCE) return `its right edge is at ${round(box.x + box.w)} px on a ${round(boardW)} px board`;
  if (boardH !== undefined && box.y + box.h > boardH + TOLERANCE) return `its bottom edge is at ${round(box.y + box.h)} px on a ${round(boardH)} px board`;
  return undefined;
}

/** Two words, or a word and a picture, that cover each other by more than a sliver. Nested elements and declared layers are left out. */
export function overlap(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  const minShare = 0.15;
  for (const board of ctx.boards) {
    const candidates = measuredVisits(ctx, board).filter(({ visit, box }) => isOverlapCandidate(visit) && !box.behind);
    candidates.forEach((a, i) => {
      for (const b of candidates.slice(i + 1)) {
        if (related(a.visit, b.visit)) continue;
        const share = overlapShare(a.box, b.box);
        if (share >= minShare) {
          out.push(fault(board, 'overlap', `${label(a.visit.el)} and ${label(b.visit.el)} overlap by ${Math.round(share * 100)}% of the smaller one.`, a.visit.el.id));
        }
      }
    });
  }
  return out;
}

function isOverlapCandidate(visit: Visit): boolean {
  const el = visit.el;
  if (MEDIA_TAGS.has(el.tag)) return true;
  return TEXT_TAGS.has(el.tag) && textOf(el).length > 0;
}

function related(a: Visit, b: Visit): boolean {
  return a.ancestors.includes(b.el) || b.ancestors.includes(a.el);
}

/** Share of the smaller box that the two boxes have in common, 0 to 1. */
export function overlapShare(a: Box, b: Box): number {
  const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ix <= 0 || iy <= 0) return 0;
  const smaller = Math.min(a.w * a.h, b.w * b.h);
  return smaller > 0 ? (ix * iy) / smaller : 0;
}
