/**
 * The ask page's states and the send path, as plain functions so they are tested without a browser.
 * Words go to Tic through the page's own request (/api/tic, say), which is allowed only with the page's own cookie.
 * The helper app never sends anything: it only shows this page.
 */

export type AskMode = 'tic' | 'code';
export interface AskFolder { id: string; name: string; root: string }
export type AskPhase = 'idle' | 'sending' | 'sent' | 'error' | 'offline';

export interface AskState {
  phase: AskPhase;
  mode: AskMode;
  folder: AskFolder | null;
  draft: string;
  error: string | null;
  sent: { link: string } | null;
  /** The Code conversation the last send went to. */
  conversation: string | null;
  /** The next Code send joins `conversation`: the person chose Follow up. A plain new message starts a new conversation. */
  followUp: boolean;
}

export type AskEvent =
  | { type: 'edit'; text: string }
  | { type: 'mode'; mode: AskMode }
  | { type: 'folder'; folder: AskFolder | null }
  | { type: 'send' }
  | { type: 'follow'; on: boolean }
  | { type: 'sent'; link: string; conversation?: string }
  | { type: 'failed'; reason: 'offline' | 'refused'; message?: string };

export const initialState = (): AskState => ({ phase: 'idle', mode: 'tic', folder: null, draft: '', error: null, sent: null, conversation: null, followUp: false });

export const OFFLINE_WORDS = 'Codoptic is not running. Open Codoptic, then send again. Your words are still here.';
export const REFUSED_WORDS = 'That did not send. Your words are still here.';

export function reduce(state: AskState, event: AskEvent): AskState {
  switch (event.type) {
    case 'edit': return { ...state, draft: event.text, sent: null, phase: state.phase === 'sending' ? 'sending' : 'idle', error: null };
    case 'mode': return { ...state, mode: event.mode, error: null };
    case 'folder': return { ...state, folder: event.folder, error: null };
    case 'send': {
      if (state.phase === 'sending' || state.draft.trim() === '') return state;
      if (state.mode === 'code' && !state.folder) return { ...state, error: 'Choose a folder first.' };
      return { ...state, phase: 'sending', error: null };
    }
    case 'follow': return { ...state, followUp: event.on && state.conversation !== null };
    case 'sent': return { ...state, phase: 'sent', draft: '', error: null, sent: { link: event.link }, conversation: event.conversation ?? state.conversation, followUp: false };
    case 'failed': return event.reason === 'offline'
      ? { ...state, phase: 'offline', error: OFFLINE_WORDS }
      : { ...state, phase: 'error', error: event.message ?? REFUSED_WORDS };
  }
}

export interface SendRequest { url: string; method: 'POST'; body: Record<string, unknown> }

/** The request the page makes for a send. Refuses a send that has no Tic to go to or no folder to run in. */
export function buildSend(input: { mode: AskMode; text: string; tic?: string; folder?: AskFolder | null; sessionId?: string }): SendRequest {
  const text = input.text.trim();
  if (input.mode === 'tic') {
    if (!input.tic) throw new Error('Tic is not ready yet. Open Tic once, then try again.');
    return { url: '/api/tic', method: 'POST', body: { do: 'say', tic: input.tic, text } };
  }
  if (!input.folder) throw new Error('Choose a folder first.');
  // The same route the phone and the MCP use: the run goes on after the box lets go, and shows in Code Space's list.
  return {
    url: '/api/code-space/runs/start',
    method: 'POST',
    body: { projectRoot: input.folder.root, prompt: text, mode: 'code', ...(input.sessionId ? { sessionId: input.sessionId } : {}) },
  };
}

/** The address behind "Open the full conversation": the Code conversation the run wrote into, or the Tic that heard the words. */
export function sentLink(input: { mode: AskMode; sessionId?: string; tic?: string }): string {
  if (input.mode === 'code') return `/code-space?session=${encodeURIComponent(input.sessionId ?? '')}`;
  return input.tic ? `/tic?tic=${encodeURIComponent(input.tic)}` : '/tic';
}

/** The conversation id a send uses: the last one only when Follow up was chosen, otherwise the fresh id the page made for this task. */
export function sessionForSend(state: AskState, fresh: string): string {
  return state.mode === 'code' && state.followUp && state.conversation ? state.conversation : fresh;
}

/** The draft kept in the page's own store, so a hidden and shown box, or a reload, brings back what was typed. */
export const DRAFT_KEY = 'codoptic.askBox.draft';
export function readDraft(store: Pick<Storage, 'getItem'>): string {
  try {
    return store.getItem(DRAFT_KEY) ?? '';
  } catch {
    return '';
  }
}
export function rememberDraft(store: Pick<Storage, 'setItem' | 'removeItem'>, text: string): void {
  try {
    if (text) store.setItem(DRAFT_KEY, text);
    else store.removeItem(DRAFT_KEY);
  } catch {
    // A store that refuses writes only loses the kept draft; the box still works.
  }
}

/** The folders the person chose, most recent first, kept in the page store. The box lists them in this order. */
export const RECENT_FOLDERS_KEY = 'codoptic.askBox.recentFolders';
const MAX_RECENT_FOLDERS = 8;

export function rememberFolder(recent: string[], id: string): string[] {
  return [id, ...recent.filter((item) => item !== id)].slice(0, MAX_RECENT_FOLDERS);
}

/** Remembered folders first, in their order; the rest keep the order they came in. */
export function orderFolders<T extends { id: string }>(projects: T[], recent: string[]): T[] {
  const rank = (id: string) => {
    const index = recent.indexOf(id);
    return index < 0 ? recent.length : index;
  };
  return [...projects].sort((a, b) => rank(a.id) - rank(b.id));
}

export function readRecentFolders(store: Pick<Storage, 'getItem'>): string[] {
  try {
    const value: unknown = JSON.parse(store.getItem(RECENT_FOLDERS_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, MAX_RECENT_FOLDERS) : [];
  } catch {
    return [];
  }
}

export function writeRecentFolders(store: Pick<Storage, 'setItem'>, ids: string[]): void {
  try {
    store.setItem(RECENT_FOLDERS_KEY, JSON.stringify(ids));
  } catch {
    // Losing the order only means the list starts again in its own order.
  }
}
