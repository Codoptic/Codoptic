/**
 * Where a board's name is drawn: 24 px above the board's top edge, as wide as the board. The floating bars keep off these
 * rectangles, so a name is never covered when there is room to put the bar somewhere else. Pure, so it is tested alone.
 */
import type { Rect } from '../canvas/resize';

/** The gap between a board's top edge and its name, in screen pixels. Matches the name's offset on the canvas. */
export const NAME_DROP = 24;
/** The height the name's line takes, in screen pixels. */
const NAME_HEIGHT = 20;

/** The screen rectangle a board's name covers, given the board's own screen rectangle. */
export function boardNameRect(board: Rect): Rect {
  return { x: board.x, y: board.y - NAME_DROP, w: board.w, h: NAME_HEIGHT };
}
