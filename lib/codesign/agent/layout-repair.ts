/**
 * Repairs a board that was made from a layout, by code, before any model is asked. The same words are tried in the other
 * layouts of its family and size; each candidate is drawn and checked with the same measured checks as the look step. The first
 * with no fault wins. When none is clean, the one with the fewest and mildest faults wins, the original board included.
 * A layout that would leave words out is used only when nothing else is clean, and the caller is told which words.
 */
import type { Browser } from 'playwright';
import { drawBoard } from '../look/draw';
import { findingsOf } from '../look/fix';
import { findLayout, layoutsOf } from '../layouts';
import type { FillOk, Layout, SizeKey } from '../layouts';
import { contentOfBoard, fillBoardContent, remapContent } from './fill';
import { measureFilled } from './measure-filled';
import type { Board, Design, DesignOp, Finding } from '../types';

/** A board may take at most this long to be repaired by code. */
export const LAYOUT_REPAIR_BUDGET_MS = 4000;
/** At most this many other layouts are tried for one board. */
export const MAX_LAYOUT_TRIES = 8;

/** The rules that mean words do not fit or are hidden: these weigh more than the rest when two boards have the same count. */
const SEVERE = new Set<Finding['rule']>(['overflow', 'clipped', 'outside', 'overlap', 'covered', 'word-split', 'empty']);

export interface LayoutRepair {
  /** False when the board as it is was the best option: nothing was changed. */
  changed: boolean;
  /** The layout the board uses after the repair. */
  layout: string;
  /** The design operations that draw the board with that layout. Empty when unchanged. */
  ops: DesignOp[];
  /** The measured faults of the board after the repair. */
  faults: Finding[];
  advice: Finding[];
  /** Words the chosen layout leaves out. Only set when nothing clean keeps every word. */
  left: string[];
}

interface Candidate {
  layout: string;
  board: Board;
  left: string[];
  faults: Finding[];
  advice: Finding[];
  ops: DesignOp[];
}

/** Fewer faults first, then fewer severe faults, then less advice. */
function worseThan(a: { faults: Finding[]; advice: Finding[] }, b: { faults: Finding[]; advice: Finding[] }): boolean {
  if (a.faults.length !== b.faults.length) return a.faults.length > b.faults.length;
  const sa = a.faults.filter((f) => SEVERE.has(f.rule)).length;
  const sb = b.faults.filter((f) => SEVERE.has(f.rule)).length;
  if (sa !== sb) return sa > sb;
  return a.advice.length > b.advice.length;
}

/** The layouts the boards either side of this one on its page already use: a neighbour is never given the same layout. */
function neighbourLayouts(design: Design, board: Board): Set<string> {
  const row = design.boards.filter((b) => b.page === board.page).sort((a, b) => a.x - b.x);
  const at = row.findIndex((b) => b.id === board.id);
  const out = new Set<string>();
  for (const i of [at - 1, at + 1]) {
    const layout = row[i]?.fill?.layout;
    if (layout) out.add(layout);
  }
  return out;
}

/** The board as it would be with another layout's drawing; the id, name, place, page and theme stay the same. */
function boardWith(board: Board, layout: Layout, filled: FillOk, content: Record<string, unknown>): Board {
  const { fluid: _was, ...rest } = board;
  const samples = board.fill?.samples?.filter((name) => layout.slots.some((s) => s.name === name));
  return {
    ...rest,
    kind: filled.kind,
    w: filled.w,
    h: filled.h,
    ...(filled.fluid ? { fluid: true } : {}),
    root: filled.root,
    fill: { layout: layout.id, theme: filled.theme, size: filled.size, content, ...(samples?.length ? { samples } : {}) },
  };
}

/** The operations that swap one board for the drawn candidate, with any token the design lacks added first. */
function swapOps(design: Design, board: Board, next: Board, tokens: Array<{ name: string; value: string; kind: 'colour' | 'font' | 'size' | 'space' | 'radius' | 'other' }>): DesignOp[] {
  const missing = tokens.filter((t) => !design.tokens.some((d) => d.name === t.name));
  const index = design.boards.indexOf(board);
  return [
    ...missing.map((t): DesignOp => ({ op: 'token.put', token: { name: t.name, value: t.value, kind: t.kind } })),
    { op: 'board.remove', board: board.id },
    { op: 'board.add', board: next, index },
  ];
}

function withBoard(design: Design, next: Board): Design {
  return { ...design, boards: design.boards.map((b) => (b.id === next.id ? next : b)) };
}

/**
 * Tries the other layouts for one board made from a layout. Returns undefined when the board is not made from a layout or has no
 * fault to repair. Otherwise returns what the board should be, which may be the board as it is.
 */
export async function repairLayoutByCode(design: Design, boardId: string, browser: Browser, options: { budgetMs?: number; maxTries?: number } = {}): Promise<LayoutRepair | undefined> {
  const board = design.boards.find((b) => b.id === boardId);
  const record = board?.fill;
  const from = record ? findLayout(record.layout) : undefined;
  if (!board || !record || !from) return undefined;
  const content = contentOfBoard(board)?.content ?? record.content;
  const size = (from.sizes.includes(record.size as SizeKey) ? record.size : from.defaultSize) as SizeKey;
  const original = findingsOf(design, boardId, await drawBoard(design, boardId, { browser }).then((r) => ({ ...r.boxes, covers: r.covers, missingPictures: r.missingPictures })));
  const keep: LayoutRepair = { changed: false, layout: from.id, ops: [], faults: original.faults, advice: original.advice, left: [] };
  if (original.faults.length === 0) return keep;

  const budget = options.budgetMs ?? LAYOUT_REPAIR_BUDGET_MS;
  const maxTries = options.maxTries ?? MAX_LAYOUT_TRIES;
  const started = Date.now();
  const avoid = neighbourLayouts(design, board);
  const order = layoutsOf(from.family)
    .filter((l) => l.id !== from.id && !avoid.has(l.id) && l.sizes.includes(size))
    .map((l) => ({ l, moved: remapContent(content, from, l), shared: l.slots.filter((s) => s.name in content).length }))
    // The layout that keeps the most words comes first, then the one that names the most of the same slots, then the library's order.
    .sort((a, b) => a.moved.left.length - b.moved.left.length || b.shared - a.shared || a.l.id.localeCompare(b.l.id));

  const lossy: Candidate[] = [];
  const kept: Candidate[] = [];
  let tried = 0;
  for (const { l, moved } of order) {
    if (tried >= maxTries || Date.now() - started > budget) break;
    tried += 1;
    const filled = await fillBoardContent({ layout: l.id, theme: record.theme, size, content: moved.content }, (f) => measureFilled(design, f));
    if (!filled.ok) continue;
    const next = boardWith(board, l, filled, moved.content);
    const trial = withBoard(design, next);
    const drawn = await drawBoard(trial, boardId, { browser }).then((r) => ({ ...r.boxes, covers: r.covers, missingPictures: r.missingPictures }));
    const { faults, advice } = findingsOf(trial, boardId, drawn);
    const candidate: Candidate = { layout: l.id, board: next, left: moved.left, faults, advice, ops: swapOps(design, board, next, filled.tokens) };
    if (faults.length === 0 && moved.left.length === 0) return { changed: true, layout: l.id, ops: candidate.ops, faults, advice, left: [] };
    if (faults.length === 0) lossy.push(candidate);
    else if (moved.left.length === 0) kept.push(candidate);
  }

  // Nothing clean keeps every word: a clean layout that leaves words out is taken, and the caller is told which words.
  const cleanLossy = lossy[0];
  if (cleanLossy) return { changed: true, layout: cleanLossy.layout, ops: cleanLossy.ops, faults: [], advice: cleanLossy.advice, left: cleanLossy.left };

  // Nothing is clean: the fewest and mildest faults win, the board as it is included.
  let best: LayoutRepair = keep;
  for (const c of kept) {
    if (worseThan({ faults: best.faults, advice: best.advice }, { faults: c.faults, advice: c.advice })) {
      best = { changed: true, layout: c.layout, ops: c.ops, faults: c.faults, advice: c.advice, left: [] };
    }
  }
  return best;
}
