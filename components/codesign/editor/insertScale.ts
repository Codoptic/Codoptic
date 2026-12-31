/**
 * How big a new element is, and where it goes, for the board it lands on. Text, shapes, icons, tables and charts are sized to
 * the board: a slide or poster is read from across a room, a phone or web board at the usual body size. Pure, so the rules are
 * tested without a browser.
 */
import type { InsertKind } from './shortcuts';

interface BoardLike {
  kind: string;
  w: number;
  h: number;
}

/** Slides, posters and posts are read at a distance, so their text is a twentieth of the shorter side. */
const LARGE_KINDS = new Set(['slide', 'poster', 'social']);
/** The normal body size on phone, web and document boards, in board pixels. */
const BODY_PX = 16;
/** How far in from each edge of the board a new element is kept, as a share of the board. */
const EDGE_SHARE = 0.05;

const shorter = (b: { w: number; h: number }) => Math.min(b.w, b.h);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));

/** The size of text on a board, in board pixels. */
export function textSizeFor(board: BoardLike): number {
  return LARGE_KINDS.has(board.kind) ? Math.round(shorter(board) / 20) : BODY_PX;
}

/** The size of a new element of a kind, scaled to the board it goes on. Text is one line of a short heading at least. */
export function insertSizeFor(kind: InsertKind, board: BoardLike): { w: number; h: number } {
  const short = shorter(board);
  switch (kind) {
    case 'text': {
      const font = textSizeFor(board);
      return { w: Math.min(Math.round(font * 14), board.w), h: Math.round(font * 1.3) };
    }
    case 'rectangle':
      return { w: Math.round(short * 0.25), h: Math.round(short * 0.16) };
    case 'circle': {
      const d = Math.round(short * 0.16);
      return { w: d, h: d };
    }
    case 'line':
      return { w: Math.round(board.w * 0.3), h: Math.max(2, Math.round(short / 160)) };
    case 'arrow':
      return { w: Math.round(short * 0.25), h: 16 };
  }
}

/** The side of a new icon: a twelfth of the shorter side, between 24 and 240 board pixels. */
export function iconSizeFor(board: BoardLike): number {
  return clamp(Math.floor(shorter(board) / 12), 24, 240);
}

/** A new table: a share of the board's width, never narrower than 240, and about three rows high for its width. */
export function tableSizeFor(board: BoardLike): { w: number; h: number } {
  const w = clamp(Math.round(board.w * 0.45), Math.min(240, board.w), board.w);
  return { w, h: Math.round(w * 0.3) };
}

/** A new chart: a share of the board's width, never narrower than 240, and a little taller than wide for its width. */
export function chartSizeFor(board: BoardLike): { w: number; h: number } {
  // A narrow phone board gives a chart nearly all its width, or its labels could not be read.
  const w = clamp(Math.round(board.w * (board.w < 600 ? 0.85 : 0.4)), Math.min(240, board.w), board.w);
  return { w, h: Math.round(w * 0.55) };
}

/**
 * Where an element of `size` goes on a board: the middle of the part of the board that is in view (the whole board when none
 * of it is), kept at least five per cent in from every edge of the board. Returns the top left, in board pixels.
 */
export function visibleSpot(board: { x: number; y: number; w: number; h: number }, view: { x: number; y: number; w: number; h: number }, size: { w: number; h: number }): { x: number; y: number } {
  const x0 = Math.max(board.x, view.x);
  const y0 = Math.max(board.y, view.y);
  const x1 = Math.min(board.x + board.w, view.x + view.w);
  const y1 = Math.min(board.y + board.h, view.y + view.h);
  const hasView = x1 > x0 && y1 > y0;
  const cx = hasView ? (x0 + x1) / 2 - board.x : board.w / 2;
  const cy = hasView ? (y0 + y1) / 2 - board.y : board.h / 2;
  return { x: keepIn(cx - size.w / 2, board.w, size.w), y: keepIn(cy - size.h / 2, board.h, size.h) };
}

/** A position along one side, moved in until it is at least five per cent from each edge, or as far in as the board allows. */
function keepIn(start: number, length: number, size: number): number {
  const lo = EDGE_SHARE * length;
  const hi = length - EDGE_SHARE * length - size;
  if (hi < lo) return Math.round(clamp(start, 0, Math.max(0, length - size)));
  return Math.round(clamp(start, lo, hi));
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** An element over this share of its board is a background: new elements go on it, not beside it. */
const BACKGROUND_SHARE = 0.8;

/**
 * Where a new element goes when elements are there already: `at` when it covers none of them, else the nearest place beside,
 * under or over one of them that is clear and on the board. With no clear place it takes the one that covers least, and
 * never lands exactly on another (a chart covered a table whole, 31 Dec 2026).
 */
export function clearSpot(at: { x: number; y: number }, taken: Box[], size: { w: number; h: number }, board: { w: number; h: number }): { x: number; y: number } {
  const others = taken.filter((t) => t.w > 0 && t.h > 0 && t.w * t.h < BACKGROUND_SHARE * board.w * board.h);
  const covers = (p: { x: number; y: number }) => others.some((t) => p.x < t.x + t.w && t.x < p.x + size.w && p.y < t.y + t.h && t.y < p.y + size.h);
  if (!covers(at)) return at;
  const gap = Math.round(shorter(board) / 45);
  const fits = (p: { x: number; y: number }) => p.x === keepIn(p.x, board.w, size.w) && p.y === keepIn(p.y, board.h, size.h);
  const beside = others.flatMap((t) => {
    const under = Math.round(t.y + t.h + gap);
    const over = Math.round(t.y - gap - size.h);
    const right = Math.round(t.x + t.w + gap);
    const left = Math.round(t.x - gap - size.w);
    const [tx, ty] = [Math.round(t.x), Math.round(t.y)];
    return [{ x: at.x, y: under }, { x: tx, y: under }, { x: right, y: at.y }, { x: right, y: ty }, { x: at.x, y: over }, { x: tx, y: over }, { x: left, y: at.y }, { x: left, y: ty }];
  });
  const far = (p: { x: number; y: number }) => Math.hypot(p.x - at.x, p.y - at.y);
  const clear = beside.filter((p) => fits(p) && !covers(p)).sort((a, b) => far(a) - far(b))[0];
  if (clear) return clear;
  // No clear place: the one on the board that covers least of what is there.
  const hidden = (p: { x: number; y: number }) => others.reduce((sum, t) => sum + Math.max(0, Math.min(p.x + size.w, t.x + t.w) - Math.max(p.x, t.x)) * Math.max(0, Math.min(p.y + size.h, t.y + t.h) - Math.max(p.y, t.y)), 0);
  const onBoard = beside.map((q) => ({ x: keepIn(q.x, board.w, size.w), y: keepIn(q.y, board.h, size.h) }));
  let p = [at, ...onBoard].sort((q, r) => hidden(q) - hidden(r) || far(q) - far(r))[0]!;
  // Never exactly on another one, which would hide it.
  for (let i = 0; i < 20 && others.some((t) => Math.abs(t.x - p.x) < gap && Math.abs(t.y - p.y) < gap); i += 1) {
    p = { x: keepIn(p.x + gap, board.w, size.w), y: keepIn(p.y + gap, board.h, size.h) };
  }
  return p;
}

/** The board with the most of its area in view, or none when no board is in view. Ties keep the earlier board. */
export function boardInView<T extends { x: number; y: number; w: number; h: number }>(boards: T[], view: { x: number; y: number; w: number; h: number }): T | null {
  let best: T | null = null;
  let bestArea = 0;
  for (const b of boards) {
    const w = Math.min(b.x + b.w, view.x + view.w) - Math.max(b.x, view.x);
    const h = Math.min(b.y + b.h, view.y + view.h) - Math.max(b.y, view.y);
    const area = w > 0 && h > 0 ? w * h : 0;
    if (area > bestArea) {
      best = b;
      bestArea = area;
    }
  }
  return best;
}

/** A clicked point, taken as the top left of a new element, kept five per cent in from every edge of the board. Board pixels. */
export function placeAt(board: { w: number; h: number }, point: { x: number; y: number }, size: { w: number; h: number }): { x: number; y: number } {
  return { x: keepIn(point.x, board.w, size.w), y: keepIn(point.y, board.h, size.h) };
}
