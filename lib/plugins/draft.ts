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
