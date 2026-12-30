/**
 * Which side panel the editor opens with. From 1200 px the chat opens beside the board, unless the person closed it last time
 * on a wide screen; narrower, the panel stays closed and a Chat button opens it. Pure, apart from the remembered choice.
 */
export const WIDE_WIDTH = 1200;
export const PANEL_MEMORY_KEY = 'codesign.panel';

export function startPanel(width: number, remembered: string | null): string | null {
  if (width < WIDE_WIDTH) return null;
  return remembered === 'closed' ? null : 'chat';
}

/** The person's last choice on a wide screen, or null. Storage can be blocked, so a failure reads as no choice. */
export function readRememberedPanel(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(PANEL_MEMORY_KEY);
  } catch {
    return null;
  }
}

/** Remembers whether the person has the panel open on a wide screen. Narrower screens do not change the choice. */
export function rememberPanel(open: boolean, width: number): void {
  if (width < WIDE_WIDTH) return;
  try {
    localStorage.setItem(PANEL_MEMORY_KEY, open ? 'open' : 'closed');
  } catch {
    // Storage blocked: the panel simply opens again next time.
  }
}
