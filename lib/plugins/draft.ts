/**
 * A try from the Plugins page, handed to Tic or Code with its words filled in but not sent. The page stages it here before it
 * navigates; the receiving composer takes it once when it opens. Nothing is sent by this module.
 */
export const ASK_KEY = 'codoptic.plugins.ask';

export type AskTarget = 'tic' | 'code';

export function stageAsk(target: AskTarget, text: string, store: Pick<Storage, 'setItem'> = sessionStorage): void {
  store.setItem(ASK_KEY, JSON.stringify({ target, text }));
}

/** Returns the staged words for this target once, then clears them. Anything else staged for the other target stays. */
export function takeAsk(target: AskTarget, store: Pick<Storage, 'getItem' | 'removeItem'> = sessionStorage): string | null {
  const raw = store.getItem(ASK_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { target?: unknown; text?: unknown };
    if (parsed.target !== target || typeof parsed.text !== 'string') return null;
    store.removeItem(ASK_KEY);
    return parsed.text;
  } catch {
    store.removeItem(ASK_KEY);
    return null;
  }
}

/** The composer's words after a staged ask: an empty box takes the ask; a draft the person has is kept, and the ask goes on a new line after it. */
export function draftWithAsk(existing: string, asked: string | null): string {
  if (asked === null || asked === '') return existing;
  if (existing.trim() === '') return asked;
  return `${existing}${existing.endsWith('\n') ? '' : '\n'}${asked}`;
}

/** Focuses the editable box in root (or root itself) with the caret after its last character. Nothing is sent. False when there is no box. */
export function focusAtEnd(root: Element | null | undefined): boolean {
  if (!root || typeof window === 'undefined') return false;
  const box = root instanceof HTMLElement && root.matches('[contenteditable="true"]') ? root : root.querySelector<HTMLElement>('[contenteditable="true"]');
  if (!box) return false;
  box.focus();
  const selection = window.getSelection();
  if (!selection) return false;
  const range = document.createRange();
  range.selectNodeContents(box);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}
