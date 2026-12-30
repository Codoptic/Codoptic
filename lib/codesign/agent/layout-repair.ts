/**
 * Repairs a board that was made from a layout, by code, before any model is asked. The board's own layout is tried first with its
 * type one and two steps smaller, then the other layouts of its family and size. Only a candidate that holds every word of the board
 * is tried: a layout that would leave a word out is never chosen. Each candidate is drawn and checked with the same measured checks
 * as the look step. The first with no fault wins. When none is clean, the complete candidate with the fewest and mildest faults wins,
 * the original board included, and the model is asked to shorten the words.
 */
import type { Browser } from 'playwright';
import { drawBoard } from '../look/draw';
import { findingsOf } from '../look/fix';
import { findLayout, layoutsOf } from '../layouts';
import { fillLayout } from '../layouts';
import type { FillOk, Layout, SizeKey } from '../layouts';
import { contentOfBoard, fillBoardContent, remapContent, tagSlots } from './fill';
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
}

interface Candidate {
  layout: string;
  board: Board;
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

/** The text of a value, as the pieces a board shows: words, list items and the value and label of each figure. */
function fragmentsOf(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [JSON.stringify(value).slice(1, -1)] : [];
  if (typeof value === 'number') return [String(value)];
  if (Array.isArray(value)) return value.flatMap(fragmentsOf);
  if (value && typeof value === 'object') return Object.values(value).flatMap(fragmentsOf);
  return [];
}

/** True when every word the board had is still shown, in the same slot or in another one. A slot left out is a lost word. */
export function keepsEveryWord(original: Record<string, unknown>, kept: Record<string, unknown>): boolean {
  const json = JSON.stringify(kept);
  return Object.entries(original).every(([key, value]) => {
    if (value === undefined || value === null || value === '') return true;
    if (key in kept && kept[key] === value) return true;
    return fragmentsOf(value).every((fragment) => json.includes(fragment));
  });
}

/** The same layout with every text slot stepped down the type scale by one or two steps. Undefined when it cannot be drawn. */
function fillSmaller(from: Layout, theme: string, size: SizeKey, content: Record<string, unknown>, step: number): FillOk | undefined {
  const extra = Object.fromEntries(from.slots.filter((s) => s.kind === 'text').map((s) => [s.name, step]));
  const result = fillLayout(from.id, { theme, size, content }, extra);
  if (!result.ok) return undefined;
  return { ...result, root: tagSlots(result.root, from, content) };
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
  const keep: LayoutRepair = { changed: false, layout: from.id, ops: [], faults: original.faults, advice: original.advice };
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

  const drawCandidate = async (layout: Layout, filled: FillOk, moved: Record<string, unknown>): Promise<Candidate> => {
    const next = boardWith(board, layout, filled, moved);
    const trial = withBoard(design, next);
    const drawn = await drawBoard(trial, boardId, { browser }).then((r) => ({ ...r.boxes, covers: r.covers, missingPictures: r.missingPictures }));
    const { faults, advice } = findingsOf(trial, boardId, drawn);
    return { layout: layout.id, board: next, faults, advice, ops: swapOps(design, board, next, filled.tokens) };
  };

  // Candidates that keep every word: the board's own layout with smaller type first, then the other layouts of its family.
  const candidates: Candidate[] = [];
  let tried = 0;
  for (const step of [1, 2]) {
    if (tried >= maxTries || Date.now() - started > budget) break;
    const filled = fillSmaller(from, record.theme, size, content, step);
    if (!filled) continue;
    tried += 1;
    const candidate = await drawCandidate(from, filled, content);
    candidates.push(candidate);
    if (candidate.faults.length === 0) return { changed: true, layout: candidate.layout, ops: candidate.ops, faults: [], advice: candidate.advice };
  }
  for (const { l, moved } of order) {
    if (tried >= maxTries || Date.now() - started > budget) break;
    if (!keepsEveryWord(content, moved.content)) continue;
    tried += 1;
    const filled = await fillBoardContent({ layout: l.id, theme: record.theme, size, content: moved.content }, (f) => measureFilled(design, f));
    if (!filled.ok) continue;
    const candidate = await drawCandidate(l, filled, moved.content);
    if (candidate.faults.length === 0) return { changed: true, layout: l.id, ops: candidate.ops, faults: [], advice: candidate.advice };
    candidates.push(candidate);
  }

  // Nothing is clean: the fewest and mildest faults win, the board as it is included.
  let best: LayoutRepair = keep;
  for (const c of candidates) {
    if (worseThan({ faults: best.faults, advice: best.advice }, { faults: c.faults, advice: c.advice })) {
      best = { changed: true, layout: c.layout, ops: c.ops, faults: c.faults, advice: c.advice };
    }
  }
  return best;
}
