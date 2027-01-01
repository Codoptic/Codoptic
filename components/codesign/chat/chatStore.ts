/**
 * One conversation per design, kept outside the panel. The panel is taken down whenever another tab is opened or the panel is
 * closed, so a conversation kept inside it was lost, and a turn still running had nothing to report to. Lines and history also go
 * to this browser's local storage under the design's id, so a reload, a new tab or a restart keeps them. The server keeps no chat.
 */
import type { Line } from './transcript';

export interface ChatFile { name: string; data: string }
export interface ChatState {
  lines: Line[];
  draft: string;
  files: ChatFile[];
  /** When the running turn began, or null when none runs. */
  since: number | null;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** The last offer of words taken from the editor, so an offer lands once however often the panel opens. */
  taken: number | null;
}

/** The most lines kept over a reload. */
const KEPT_LINES = 80;
/** The most messages of the model's history kept over a reload. */
const HISTORY_KEPT = 40;
const EMPTY: ChatState = { lines: [], draft: '', files: [], since: null, history: [], taken: null };
const KEY = (id: string) => `codesign.chat.${id}`;

const chats = new Map<string, ChatState>();
const listeners = new Map<string, Set<() => void>>();
const running = new Map<string, AbortController>();

function saved(id: string): ChatState {
  try {
    // A chat saved by an earlier build of this tab is read once, then moved to local storage on the next write.
    const raw = JSON.parse(localStorage.getItem(KEY(id)) ?? sessionStorage.getItem(KEY(id)) ?? 'null') as Partial<ChatState> | null;
    if (raw && Array.isArray(raw.lines) && Array.isArray(raw.history)) return { ...EMPTY, lines: raw.lines, history: raw.history };
  } catch {
    // Storage blocked or unreadable: the conversation starts empty.
  }
  return EMPTY;
}

export function readChat(id: string): ChatState {
  let state = chats.get(id);
  if (!state) {
    state = saved(id);
    chats.set(id, state);
  }
  return state;
}

/** What the server draws, before there is a tab to read. */
export const emptyChat = (): ChatState => EMPTY;

export function changeChat(id: string, change: (now: ChatState) => Partial<ChatState>): void {
  const now = readChat(id);
  const next = { ...now, ...change(now) };
  chats.set(id, next);
  // Written when the lines or the history change, so a person's message is kept even if the page is closed mid-turn.
  if (next.lines !== now.lines || next.history !== now.history) {
    try {
      localStorage.setItem(KEY(id), JSON.stringify({ lines: next.lines.slice(-KEPT_LINES), history: next.history.slice(-HISTORY_KEPT) }));
    } catch {
      // Storage blocked or full: the conversation still works until the page is left.
    }
  }
  for (const tell of listeners.get(id) ?? []) tell();
}

export function watchChat(id: string, tell: () => void): () => void {
  const own = listeners.get(id) ?? new Set();
  listeners.set(id, own.add(tell));
  return () => own.delete(tell);
}

/** The switch that stops the running turn of a design. Null clears it. */
export function holdTurn(id: string, turn: AbortController | null): void {
  if (turn) running.set(id, turn);
  else running.delete(id);
}
export const stopTurn = (id: string): void => running.get(id)?.abort();
