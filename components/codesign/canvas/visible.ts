/** Which boards are on screen, and where. A board outside the viewport is not mounted at all. Pure. */
import type { Board } from '@/lib/codesign/types';
import { worldToScreen, type Rect, type View } from './viewport';

export function boardScreenRect(board: Pick<Board, 'x' | 'y' | 'w' | 'h'>, view: View): Rect {
  const at = worldToScreen(view, { x: board.x, y: board.y });
  return { x: at.x, y: at.y, w: board.w * view.zoom, h: board.h * view.zoom };
}

/** The boards whose screen box touches the viewport, widened by `margin` pixels on every side. */
export function visibleBoards<T extends Pick<Board, 'x' | 'y' | 'w' | 'h'>>(boards: T[], view: View, viewport: { w: number; h: number }, margin: number): T[] {
  return boards.filter((board) => {
    const r = boardScreenRect(board, view);
    return r.x + r.w >= -margin && r.y + r.h >= -margin && r.x <= viewport.w + margin && r.y <= viewport.h + margin;
  });
}

/** The world box holding every board given, or null when there are none. */
export function pageBounds(boards: Array<Pick<Board, 'x' | 'y' | 'w' | 'h'>>): Rect | null {
  if (!boards.length) return null;
  const left = Math.min(...boards.map((b) => b.x));
  const top = Math.min(...boards.map((b) => b.y));
  const right = Math.max(...boards.map((b) => b.x + b.w));
  const bottom = Math.max(...boards.map((b) => b.y + b.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}
