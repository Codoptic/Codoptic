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
  const w = clamp(Math.round(board.w * 0.4), Math.min(240, board.w), board.w);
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
