/**
 * Where the canvas opens: the whole page when it reads at a readable size, otherwise the first board large with the next one
 * showing at its edge; on a phone, the first board fitted to the width. A view the person already had is kept. Pure.
 */
import { fitRect, type View } from './viewport';

/** Below this zoom the boards are too small to read, so the page is not shown whole on open. */
export const READABLE_ZOOM = 0.35;
const PAD = 16;
/** Room above the first board for its name, which sits 24 px above it. */
export const LABEL_ROOM = 32;

interface Box { id?: string; x: number; y: number; w: number; h: number }

/** The view of one board on its own: fitted to the width on a phone, otherwise fitted to the window. */
export function boardView(board: Box, viewport: { w: number; h: number }, phone: boolean): View {
  if (phone) {
    const zoom = Math.min(1, (viewport.w - 2 * PAD) / Math.max(1, board.w));
    return { x: board.x - PAD / zoom, y: board.y - (PAD + LABEL_ROOM) / zoom, zoom };
  }
  return fitRect(board, viewport, PAD, { topRoom: LABEL_ROOM });
}

/** The view the canvas opens at: the saved one, else the page, else the first board with the next one at the edge. */
export function openingView(args: { boards: Box[]; viewport: { w: number; h: number }; saved: View | null; phone: boolean }): View {
  const { boards, viewport, saved, phone } = args;
  if (saved) return saved;
  if (boards.length === 0) return { x: 0, y: 0, zoom: 1 };
  const first = boards[0]!;
  if (phone) return boardView(first, viewport, true);
  const left = Math.min(...boards.map((b) => b.x));
  const top = Math.min(...boards.map((b) => b.y));
  const right = Math.max(...boards.map((b) => b.x + b.w));
  const bottom = Math.max(...boards.map((b) => b.y + b.h));
  const whole = fitRect({ x: left, y: top, w: right - left, h: bottom - top }, viewport, PAD, { topRoom: LABEL_ROOM });
  if (whole.zoom >= READABLE_ZOOM || boards.length === 1) return whole;
  // Make the first board the size of most of the window, leaving the next one at the right edge.
  const zoom = Math.min(1, (viewport.h - 2 * PAD - LABEL_ROOM) / Math.max(1, first.h), (viewport.w - 2 * PAD) / (first.w * 1.25));
  return { x: first.x - PAD / zoom, y: first.y + first.h / 2 - (viewport.h + LABEL_ROOM) / 2 / zoom, zoom };
}

/**
 * The view in the space left above an open sheet on a phone. With a focus (the selected element, in board coordinates) that
 * element is fitted, so it reads at a usable size; otherwise the whole board is fitted. Either way it stays above the sheet.
 */
export function sheetView(board: Box, space: { w: number; h: number }, focus?: Box): View {
  if (!focus) return fitRect(board, space, PAD, { topRoom: LABEL_ROOM });
  const rect = { x: board.x + focus.x, y: board.y + focus.y, w: focus.w, h: focus.h };
  const v = fitRect(rect, space, PAD, { topRoom: LABEL_ROOM, enlarge: true });
  const zoom = Math.min(1, v.zoom);
  // Keep the focus at the top of the space, under the name room, and centred across the width.
  return { x: rect.x + rect.w / 2 - space.w / 2 / zoom, y: rect.y - (PAD + LABEL_ROOM) / zoom, zoom };
}
