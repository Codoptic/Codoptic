/**
 * One conversation per design, kept outside the panel. The panel is taken down whenever another tab is opened or the panel is
 * closed, so a conversation kept inside it was lost, and a turn still running had nothing to report to. The conversation is kept
 * with the design on the server (the chat route), and a copy stays in this browser's local storage for a quick start. Both are
 * written when a message is sent and when a turn ends, and at most every two seconds in between while a reply streams.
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
  /** The last saved revision this page knows of (the server's count). A chat saved without one counts as 0. */
  revision: number;
}

/** The least time between two writes while a reply streams. */
export const SAVE_GAP_MS = 2000;
/** The most lines kept over a reload. */
const KEPT_LINES = 80;
/** The most messages of the model's history kept over a reload. */
const HISTORY_KEPT = 40;
const EMPTY: ChatState = { lines: [], draft: '', files: [], since: null, history: [], taken: null, revision: 0 };
const KEY = (id: string) => `codesign.chat.${id}`;

const chats = new Map<string, ChatState>();
const listeners = new Map<string, Set<() => void>>();
const running = new Map<string, AbortController>();

function saved(id: string): ChatState {
  try {
    // A chat saved by an earlier build of this tab is read once, then moved to local storage on the next write.
    const raw = JSON.parse(localStorage.getItem(KEY(id)) ?? sessionStorage.getItem(KEY(id)) ?? 'null') as Partial<ChatState> | null;
    if (raw && Array.isArray(raw.lines) && Array.isArray(raw.history)) return { ...EMPTY, lines: raw.lines, history: raw.history, revision: typeof raw.revision === 'number' ? raw.revision : 0 };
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
    void loadFromServer(id);
  }
  return state;
}

/** Lines from both copies, each kept once per time it appears (so a message sent twice is kept twice). The server's come first. */
export function mergeLines<T>(server: T[], mine: T[]): T[] {
  const left = new Map<string, number>();
  for (const x of server) left.set(JSON.stringify(x), (left.get(JSON.stringify(x)) ?? 0) + 1);
  const extra = mine.filter((x) => {
    const key = JSON.stringify(x);
    const n = left.get(key) ?? 0;
    if (n > 0) {
      left.set(key, n - 1);
      return false;
    }
    return true;
  });
  return [...server, ...extra];
}

/** The server's copy is read once per design. The newer revision wins; whatever was typed here before the answer arrived is kept after it. */
const fetched = new Set<string>();
async function loadFromServer(id: string): Promise<void> {
  if (fetched.has(id) || typeof fetch === 'undefined') return;
  fetched.add(id);
  try {
    const res = await fetch(`/api/codesign/${encodeURIComponent(id)}/chat`);
    if (!res.ok) return;
    const body = (await res.json()) as { chat?: { lines?: unknown; history?: unknown; revision?: unknown } };
    if (!Array.isArray(body.chat?.lines) || !Array.isArray(body.chat?.history)) return;
    const server = { lines: body.chat.lines as Line[], history: body.chat.history as ChatState['history'], revision: typeof body.chat.revision === 'number' ? body.chat.revision : 0 };
    const now = chats.get(id) ?? EMPTY;
    chats.set(id, { ...now, lines: mergeLines(server.lines, now.lines), history: mergeLines(server.history, now.history), revision: Math.max(server.revision, now.revision) });
    for (const tell of listeners.get(id) ?? []) tell();
  } catch {
    // No server answer: this browser's copy is the one shown.
  }
}

const lastWrite = new Map<string, number>();
const pendingWrite = new Map<string, ReturnType<typeof setTimeout>>();

/** Writes the conversation to this browser and to the design on the server. A refused write (409, a newer chat is saved) merges the
 * two and sends again, at most twice. Other errors are left: the next write tries again. */
function write(id: string, attempt = 0): void {
  const state = chats.get(id) ?? EMPTY;
  lastWrite.set(id, Date.now());
  const chat = { lines: state.lines.slice(-KEPT_LINES), history: state.history };
  try {
    localStorage.setItem(KEY(id), JSON.stringify({ ...chat, revision: state.revision }));
  } catch {
    // Storage blocked or full: the server copy is still written.
  }
  if (typeof fetch === 'undefined') return;
  void fetch(`/api/codesign/${encodeURIComponent(id)}/chat`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat, basedOn: state.revision }) })
    .then(async (res) => {
      const body = (await res.json().catch(() => ({}))) as { revision?: unknown; chat?: { lines?: unknown; history?: unknown; revision?: unknown } };
      if (res.ok) {
        const revision = typeof body.revision === 'number' ? body.revision : state.revision;
        chats.set(id, { ...(chats.get(id) ?? EMPTY), revision });
        return;
      }
      if (res.status !== 409 || attempt >= 2 || !Array.isArray(body.chat?.lines) || !Array.isArray(body.chat?.history)) return;
      const newer = body.chat;
      const now = chats.get(id) ?? EMPTY;
      chats.set(id, {
        ...now,
        lines: mergeLines(newer.lines as Line[], now.lines),
        history: mergeLines(newer.history as ChatState['history'], now.history),
        revision: typeof newer.revision === 'number' ? newer.revision : now.revision,
      });
      for (const tell of listeners.get(id) ?? []) tell();
      write(id, attempt + 1);
    })
    .catch(() => undefined);
}

/** Sends the words now when a message is sent or a turn ends; while a reply streams, at most every SAVE_GAP_MS. */
function persist(id: string, now: ChatState, next: ChatState): void {
  const turnStarted = now.since === null && next.since !== null;
  const turnEnded = now.since !== null && next.since === null;
  if (turnStarted || turnEnded) {
    clearTimeout(pendingWrite.get(id));
    pendingWrite.delete(id);
    write(id);
    return;
  }
  if (next.lines === now.lines && next.history === now.history) return;
  if (pendingWrite.has(id)) return;
  const wait = Math.max(0, (lastWrite.get(id) ?? 0) + SAVE_GAP_MS - Date.now());
  if (wait === 0) write(id);
  else pendingWrite.set(id, setTimeout(() => {
    pendingWrite.delete(id);
    write(id);
  }, wait));
}

/** What the server draws, before there is a tab to read. */
export const emptyChat = (): ChatState => EMPTY;

export function changeChat(id: string, change: (now: ChatState) => Partial<ChatState>): void {
  const now = readChat(id);
  const next = { ...now, ...change(now) };
  chats.set(id, next);
  persist(id, now, next);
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
