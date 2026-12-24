/** The least the editor column keeps before the side panels give way: room for the tab actions and a readable line. */
export const EDITOR_MIN_WIDTH = 420;
const APP_RAIL_WIDTH = 84;
const EXPLORER_MIN = 260;
const AGENT_MIN = 300;

/**
 * The side panel widths to draw. The widths a user dragged are kept as they are; on a window too small for them both
 * panels give up the same share of what they hold above their minimum, so the editor is not squeezed to a sliver.
 */
export function fitPanelWidths(viewport: number, left: number, right: number, showLeft: boolean, showRight: boolean): { left: number; right: number } {
  const room = viewport - APP_RAIL_WIDTH - EDITOR_MIN_WIDTH;
  const over = (showLeft ? left : 0) + (showRight ? right : 0) - room;
  if (over <= 0) return { left, right };
  const spareLeft = showLeft ? Math.max(0, left - EXPLORER_MIN) : 0;
  const spareRight = showRight ? Math.max(0, right - AGENT_MIN) : 0;
  const share = spareLeft + spareRight ? Math.min(1, over / (spareLeft + spareRight)) : 0;
  return { left: Math.round(left - spareLeft * share), right: Math.round(right - spareRight * share) };
}
