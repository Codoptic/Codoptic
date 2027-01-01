/**
 * One conversation per design, kept outside the panel. The panel is taken down whenever another tab is opened or the panel is
 * closed, so a conversation kept inside it was lost, and a turn still running had nothing to report to. The conversation is kept
 * with the design on the server (the chat route), and a copy stays in this browser's local storage for a quick start.
 *
 * Saving: one save is on its way at a time per design. A change made meanwhile waits and sends the latest state when the answer
 * comes. A save is written when a message is sent and when a turn ends, and at most every SAVE_GAP_MS while a reply streams.
 *
 * Agreeing: after each accepted save the page keeps the list it sent (the "agreed" list) and the revision. When the server holds a
 * newer chat, the server's list is shown as it is and only what this page added since the agreed list is put after it (see
 * `rebase`). Storage keeps the lines, the revision and the agreed list together, so an unsent tail survives a reload.
 */
import type { Line } from './transcript';

export interface ChatFile { name: string; data: string }
type Message = { role: 'user' | 'assistant'; content: string };
export interface ChatState {
  lines: Line[];
  draft: string;
  files: ChatFile[];
  /** When the running turn began, or null when none runs. */
  since: number | null;
  history: Message[];
  /** The last offer of words taken from the editor, so an offer lands once however often the panel opens. */
  taken: number | null;
  /** The last saved revision this page knows of (the server's count). A chat saved without one counts as 0. */
  revision: number;
}

/** The least time between two writes while a reply streams. */
export const SAVE_GAP_MS = 2000;
/** What the server keeps of the lines and of the model's history (the server trims to these). */
const KEPT_LINES = 80;
const HISTORY_KEPT = 40;
/** What this browser keeps in storage, from the end. The same number is dropped from the lines and from the agreed lines. */
const STORED_LINES = 400;
const STORED_HISTORY = 100;
const EMPTY: ChatState = { lines: [], draft: '', files: [], since: null, history: [], taken: null, revision: 0 };
const KEY = (id: string) => `codesign.chat.${id}`;

interface Agreed { lines: Line[]; history: Message[] }
/** A save on its way, or one whose answer was lost. It is kept until the server shows it (by its id) or a later save is accepted. */
interface Pending extends Agreed { id: string }
interface Sync { agreed: Agreed; pending: Pending[]; flight: boolean; dirty: boolean; refused: boolean; refusals: number; needFetch: boolean; last: number; timer: ReturnType<typeof setTimeout> | null }
/** How many refusals in a row are merged and sent again at once; after that the save waits for the gap. */
const MAX_QUICK_RESENDS = 3;
/** How many saves whose answers were lost are kept. */
const PENDING_KEPT = 20;

const chats = new Map<string, ChatState>();
const syncs = new Map<string, Sync>();
const listeners = new Map<string, Set<() => void>>();
const running = new Map<string, AbortController>();

function syncOf(id: string): Sync {
  let s = syncs.get(id);
  if (!s) {
    s = { agreed: { lines: [], history: [] }, pending: [], flight: false, dirty: false, refused: false, refusals: 0, needFetch: false, last: 0, timer: null };
    syncs.set(id, s);
  }
  return s;
}

function saved(id: string): ChatState {
  try {
    // A chat saved by an earlier build of this tab is read once, then moved to local storage on the next write.
    const raw = JSON.parse(localStorage.getItem(KEY(id)) ?? sessionStorage.getItem(KEY(id)) ?? 'null') as {
      lines?: unknown; history?: unknown; revision?: unknown; agreed?: { lines?: unknown; history?: unknown }; pending?: unknown;
    } | null;
    if (raw && Array.isArray(raw.lines) && Array.isArray(raw.history)) {
      // A chat saved before the agreed list existed: what it held is taken as agreed.
      const agreed = raw.agreed && Array.isArray(raw.agreed.lines) && Array.isArray(raw.agreed.history)
        ? { lines: raw.agreed.lines as Line[], history: raw.agreed.history as Message[] }
        : { lines: raw.lines as Line[], history: raw.history as Message[] };
      const sync = syncOf(id);
      sync.agreed = agreed;
      sync.pending = Array.isArray(raw.pending) ? raw.pending.filter(isPending) : [];
      return { ...EMPTY, lines: raw.lines as Line[], history: raw.history as Message[], revision: typeof raw.revision === 'number' ? raw.revision : 0 };
    }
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

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The list as this page sees it, after the server's newer list. `agreed` is the list at the last accepted save; `current` is what
 * this page holds. The lines both share from the start are agreed; the rest of `current` is new here and goes after the server's
 * list. Where this page changed an agreed line (a reply still being written, say), the server's copy of the old one is taken out,
 * so the reply stays one line. Compared by position, never by a search for the same text.
 */
function rebase<T>(server: T[], agreed: T[], current: T[]): T[] {
  let k = 0;
  while (k < agreed.length && k < current.length && same(agreed[k], current[k])) k += 1;
  const replaced = agreed.slice(k);
  const tail = current.slice(k);
  let base = server;
  if (replaced.length) {
    for (let i = server.length - replaced.length; i >= 0; i -= 1) {
      if (replaced.every((line, j) => same(server[i + j], line))) {
        base = [...server.slice(0, i), ...server.slice(i + replaced.length)];
        break;
      }
    }
  }
  return [...base, ...tail];
}

const isPending = (value: unknown): value is Pending => {
  const p = value as Partial<Pending> | null;
  return Boolean(p && typeof p.id === 'string' && Array.isArray(p.lines) && Array.isArray(p.history));
};

/** The save the server shows (by its id among the recent ones) arrived: its list becomes the agreed one, and the saves before it are done. */
function settle(s: Sync, arrived: string[]): void {
  for (let i = s.pending.length - 1; i >= 0; i -= 1) {
    const p = s.pending[i]!;
    if (arrived.includes(p.id)) {
      s.agreed = { lines: p.lines, history: p.history };
      s.pending = s.pending.slice(i + 1);
      return;
    }
  }
}

const newSaveId = (): string => `${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

/** The server's copy is read once per design. Its newer list is shown as it is, with this page's unsaved additions after it.
 * An answer older than what this page knows, or one that comes while a save is on its way, is not used: that save's answer settles it. */
const fetched = new Set<string>();
async function loadFromServer(id: string): Promise<void> {
  if (fetched.has(id) || typeof fetch === 'undefined') return;
  fetched.add(id);
  try {
    const res = await fetch(`/api/codesign/${encodeURIComponent(id)}/chat`);
    if (!res.ok) return;
    const body = (await res.json()) as { chat?: { lines?: unknown; history?: unknown; revision?: unknown; saveIds?: unknown } };
    if (!Array.isArray(body.chat?.lines) || !Array.isArray(body.chat?.history)) return;
    const lines = body.chat.lines as Line[];
    const history = body.chat.history as Message[];
    const revision = typeof body.chat.revision === 'number' ? body.chat.revision : 0;
    const arrived = Array.isArray(body.chat.saveIds) ? body.chat.saveIds.filter((x): x is string => typeof x === 'string') : [];
    const s = syncOf(id);
    const now = chats.get(id) ?? EMPTY;
    // A copy that comes while a save is on its way waits for that save; a copy older than this page's revision is out of date.
    if (s.flight) {
      s.needFetch = true;
      return;
    }
    if (revision < now.revision) return;
    settle(s, arrived);
    chats.set(id, { ...now, lines: rebase(lines, s.agreed.lines, now.lines), history: rebase(history, s.agreed.history, now.history), revision });
    s.agreed = { lines, history };
    keepHere(id, chats.get(id)!, s.agreed);
    for (const tell of listeners.get(id) ?? []) tell();
  } catch {
    // No server answer: this browser's copy is the one shown.
  }
}

/** Keeps the conversation in this browser: its lines, its revision and the agreed list, together. */
function keepHere(id: string, state: ChatState, agreed: Agreed): void {
  const lineDrop = Math.max(0, state.lines.length - STORED_LINES);
  const historyDrop = Math.max(0, state.history.length - STORED_HISTORY);
  const pending = syncOf(id).pending;
  // Saves with lost answers are kept to tell this page's own words from another browser's. Without room for all, the last one is kept:
  // the words themselves matter more.
  for (const kept of pending.length > 1 ? [pending, pending.slice(-1)] : [pending]) {
    try {
      localStorage.setItem(KEY(id), JSON.stringify({
        lines: state.lines.slice(lineDrop),
        history: state.history.slice(historyDrop),
        revision: state.revision,
        agreed: { lines: agreed.lines.slice(lineDrop), history: agreed.history.slice(historyDrop) },
        pending: kept,
      }));
      return;
    } catch {
      // Storage blocked or full: the server copy is still written.
    }
  }
}

const isChat = (value: unknown): value is { lines: Line[]; history: Message[]; revision: number; saveIds?: string[] } => {
  const c = value as { lines?: unknown; history?: unknown; revision?: unknown } | undefined;
  return Boolean(c && Array.isArray(c.lines) && Array.isArray(c.history) && typeof c.revision === 'number');
};

/** Sends the conversation. One save is on its way at a time: a call made meanwhile only marks the design as changed. Each save
 * carries an id; it is kept here, in storage, before it leaves, so a lost answer can be settled later by the server's list of ids. */
function write(id: string): void {
  const s = syncOf(id);
  if (s.flight) {
    s.dirty = true;
    // The words are kept in this browser now: a reload before the save on its way is answered must not lose them.
    keepHere(id, chats.get(id) ?? EMPTY, s.agreed);
    return;
  }
  const state = chats.get(id) ?? EMPTY;
  const sent: Agreed = { lines: state.lines, history: state.history };
  const basedOn = state.revision;
  const saveId = newSaveId();
  s.pending = [...s.pending, { id: saveId, ...sent }].slice(-PENDING_KEPT);
  s.flight = true;
  s.dirty = false;
  s.refused = false;
  s.last = Date.now();
  keepHere(id, state, s.agreed);
  const chat = { lines: state.lines.slice(-KEPT_LINES), history: state.history.slice(-HISTORY_KEPT) };
  void fetch(`/api/codesign/${encodeURIComponent(id)}/chat`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat, basedOn, saveId }) })
    .then(async (res) => {
      const body = (await res.json().catch(() => ({}))) as { revision?: unknown; chat?: unknown };
      if (res.ok) {
        const revision = typeof body.revision === 'number' ? body.revision : basedOn;
        s.agreed = sent;
        s.pending = [];
        s.refusals = 0;
        const now = chats.get(id) ?? EMPTY;
        const next = { ...now, revision };
        chats.set(id, next);
        keepHere(id, next, s.agreed);
        return;
      }
      if (res.status === 409 && isChat(body.chat)) {
        // A newer chat is saved. Any save of this page that the server shows is settled first, so it is not taken for another browser's.
        const newer = body.chat;
        settle(s, newer.saveIds ?? []);
        const now = chats.get(id) ?? EMPTY;
        const next = { ...now, lines: rebase(newer.lines, s.agreed.lines, now.lines), history: rebase(newer.history, s.agreed.history, now.history), revision: newer.revision };
        s.agreed = { lines: newer.lines, history: newer.history };
        chats.set(id, next);
        keepHere(id, next, s.agreed);
        s.dirty = true;
        s.refused = s.refusals < MAX_QUICK_RESENDS;
        s.refusals += 1;
        for (const tell of listeners.get(id) ?? []) tell();
      }
    })
    .catch(() => undefined)
    .finally(() => {
      s.flight = false;
      if (s.needFetch) {
        s.needFetch = false;
        fetched.delete(id);
        void loadFromServer(id);
      }
      // A refused save is merged and sent again at once; a change made meanwhile waits for the gap, as a stream does.
      if (s.dirty && s.refused) write(id);
      else if (s.dirty) schedule(id);
    });
}

/** Writes now, or when the gap since the last write has passed. */
function schedule(id: string): void {
  const s = syncOf(id);
  if (s.timer) return;
  const wait = Math.max(0, s.last + SAVE_GAP_MS - Date.now());
  if (wait === 0) {
    write(id);
    return;
  }
  s.timer = setTimeout(() => {
    s.timer = null;
    write(id);
  }, wait);
}

/** Sends the words now when a message is sent or a turn ends; while a reply streams, at most every SAVE_GAP_MS. */
function persist(id: string, now: ChatState, next: ChatState): void {
  const turnStarted = now.since === null && next.since !== null;
  const turnEnded = now.since !== null && next.since === null;
  const s = syncOf(id);
  if (turnStarted || turnEnded) {
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    write(id);
    return;
  }
  if (next.lines === now.lines && next.history === now.history) return;
  schedule(id);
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
