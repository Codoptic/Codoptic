/** The least the conversation keeps before the side panels give way: a readable line and the composer's controls. */
export const CONVERSATION_MIN_WIDTH = 420;
const APP_RAIL_WIDTH = 76;
export const SESSIONS_WIDTH = { min: 220, usual: 260, max: 420 };
export const WORK_WIDTH = { min: 340, usual: 480, max: 1100 };

/**
 * The side panel widths to draw. The widths a person dragged are kept as they are; on a window too small for them both
 * panels give up the same share of what they hold above their minimum, so the conversation is not squeezed to a sliver.
 */
export function fitPanelWidths(viewport: number, left: number, right: number, showLeft: boolean, showRight: boolean): { left: number; right: number } {
  const room = viewport - APP_RAIL_WIDTH - CONVERSATION_MIN_WIDTH;
  const over = (showLeft ? left : 0) + (showRight ? right : 0) - room;
  if (over <= 0) return { left, right };
  const spareLeft = showLeft ? Math.max(0, left - SESSIONS_WIDTH.min) : 0;
  const spareRight = showRight ? Math.max(0, right - WORK_WIDTH.min) : 0;
  const share = spareLeft + spareRight ? Math.min(1, over / (spareLeft + spareRight)) : 0;
  return { left: Math.round(left - spareLeft * share), right: Math.round(right - spareRight * share) };
}
