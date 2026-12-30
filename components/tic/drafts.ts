import type { SendingWords } from './sending';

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

/** The messages still being sent for one Tic. Kept so a reload shows them as sending, and never sends them a second time. */
const sendingKey = (ticId: string) => `tic-sending:${ticId}`;

export function readSending(ticId: string): SendingWords[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(sendingKey(ticId)) ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is SendingWords => typeof item?.id === 'string' && typeof item?.text === 'string' && typeof item?.at === 'number');
  } catch {
    return [];
  }
}

export function writeSending(ticId: string, items: SendingWords[]): void {
  try {
    if (items.length) window.localStorage.setItem(sendingKey(ticId), JSON.stringify(items));
    else window.localStorage.removeItem(sendingKey(ticId));
  } catch {
    // Storage may be full or off: the bubble stays for this visit only.
  }
}
