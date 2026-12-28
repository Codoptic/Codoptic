/** The unsent words for each Tic, kept on this device so a reload or a switch does not lose them. */
const key = (ticId: string) => `tic-draft:${ticId}`;

export function readDraft(ticId: string): string {
  try {
    return window.localStorage.getItem(key(ticId)) ?? '';
  } catch {
    return '';
  }
}

export function writeDraft(ticId: string, text: string): void {
  try {
    if (text) window.localStorage.setItem(key(ticId), text);
    else window.localStorage.removeItem(key(ticId));
  } catch {
    // Storage may be full or off: the words stay in the box for this visit.
  }
}
