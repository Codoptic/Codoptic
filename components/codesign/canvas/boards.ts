/**
 * Adding and moving between boards: where a new board goes, how it is built from the board it copies, and which board the
 * arrow jump lands on. Pure, so the rules are tested without a browser.
 */
import { readingOrder } from '@/lib/codesign/order';
import type { Board } from '@/lib/codesign/types';

/** The gap between a new board and the one before it, in board pixels. */
const BOARD_GAP = 48;

/** A new board goes to the right of the rightmost board on the page, level with the first. */
export function nextBoardPlace(boards: Board[]): { x: number; y: number } {
  if (boards.length === 0) return { x: 0, y: 0 };
  const right = Math.max(...boards.map((b) => b.x + b.w));
  return { x: right + BOARD_GAP, y: boards[0]!.y };
}

/** A new board of the same kind and size as its source, with the look of its root and no elements yet. */
export function newBoardFrom(source: Board, page: string, at: { x: number; y: number }, id: string, rootId: string, name: string): Board {
  return {
    id,
    name,
    page,
    kind: source.kind,
    x: at.x,
    y: at.y,
    w: source.w,
    h: source.h,
    root: { id: rootId, tag: 'div', style: { ...source.root.style }, children: [] },
  };
}

/** The board the arrow jump lands on: the next or previous board on the page, in reading order (left to right, then the row below). */
export function jumpTarget(boards: Board[], current: string, step: 'next' | 'prev'): string | null {
  const ordered = readingOrder(boards);
  const at = ordered.findIndex((b) => b.id === current);
  if (at < 0) return null;
  const to = step === 'next' ? at + 1 : at - 1;
  return ordered[to]?.id ?? null;
}

/** What a new board is called, by its kind, as the templates name them. */
export const KIND_NAME: Record<Board['kind'], string> = { screen: 'Screen', slide: 'Slide', document: 'Page', poster: 'Poster', social: 'Post', free: 'Board' };

/** Boards laid out in rows of `perRow`, from the first board's place, with `gap` between them. Pure: the caller sends the moves. */
export function wrapRows(boards: Board[], perRow: number, gap: number): Array<{ id: string; x: number; y: number }> {
  if (boards.length === 0) return [];
  const origin = boards[0]!;
  const cellW = Math.max(...boards.map((b) => b.w)) + gap;
  const cellH = Math.max(...boards.map((b) => b.h)) + gap;
  return boards.map((b, i) => ({
    id: b.id,
    x: origin.x + (i % perRow) * cellW,
    y: origin.y + Math.floor(i / perRow) * cellH,
  }));
}
