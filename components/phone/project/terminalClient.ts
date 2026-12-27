'use client';

/** The phone's calls for its terminals, and the typing queue that keeps what is typed in order while the line is slow. */

export interface TerminalInfo { id: string; started: number; lastLine: string; inputSeq: number }

/** How long one typing request may take before it counts as a dropped line. */
const SEND_LIMIT_MS = 15_000;
/** A paste is cut into parts this long, so each part is under the 64 KB the Mac takes at once. */
const PART_CHARS = 16_000;
const BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000];
const TYPE_DELAY_MS = 25;

const newRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

async function call(path: string, init: RequestInit & { limitMs?: number } = {}): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const controller = new AbortController();
  const timer = init.limitMs ? setTimeout(() => controller.abort(), init.limitMs) : undefined;
  try {
    const answer = await fetch(path, { ...init, signal: controller.signal, headers: { 'content-type': 'application/json' } });
    if (answer.status === 401) {
      location.reload();
      return { status: 401, body: null };
    }
    return { status: answer.status, body: (await answer.json().catch(() => null)) as Record<string, unknown> | null };
  } finally {
    clearTimeout(timer);
  }
}

const messageOf = (body: Record<string, unknown> | null, fallback: string): string => {
  const error = body?.error as { message?: string } | undefined;
  if (typeof body?.said === 'string') return body.said;
  return error?.message ?? fallback;
};

/** The terminals this phone has open in one project. Throws when the Mac does not answer. */
export async function listTerminals(projectId: string): Promise<TerminalInfo[]> {
  const { status, body } = await call(`/api/phone/terminal?project=${encodeURIComponent(projectId)}`);
  if (status !== 200) throw new Error(messageOf(body, 'The terminals could not be read.'));
  return (body?.terminals as TerminalInfo[]) ?? [];
}

/** Opens a shell. The same name is sent again when the line drops, so the Mac opens only one. */
export async function openTerminal(projectId: string): Promise<{ ok: true; terminal: TerminalInfo } | { ok: false; said: string }> {
  const requestId = newRequestId();
  for (let attempt = 0; ; attempt += 1) {
    try {
      const { status, body } = await call('/api/phone/terminal', { method: 'POST', body: JSON.stringify({ requestId, project: projectId, cols: 80, rows: 24 }), limitMs: 20_000 });
      if (body && typeof body.ok === 'boolean') {
        return body.ok ? { ok: true, terminal: body.terminal as TerminalInfo } : { ok: false, said: messageOf(body, 'The terminal did not open.') };
      }
      if (status === 401) return { ok: false, said: 'Unlock Codoptic to go on.' };
      return { ok: false, said: 'Your Mac did not answer. Nothing was opened.' };
    } catch {
      if (attempt >= 2) return { ok: false, said: 'No answer from your Mac, so the terminal may have opened. Check the list.' };
      await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
    }
  }
}

export async function closeTerminal(id: string): Promise<{ ok: boolean; said: string }> {
  try {
    const { body, status } = await call(`/api/phone/terminal/${id}/close`, { method: 'POST', body: JSON.stringify({ requestId: newRequestId() }), limitMs: 20_000 });
    // Already gone on the Mac counts as closed, so it leaves the list too.
    if (status === 404) return { ok: true, said: 'That terminal was already closed.' };
    if (body && typeof body.ok === 'boolean') return { ok: body.ok, said: String(body.said ?? '') };
    return { ok: false, said: 'The terminal did not close. Try again.' };
  } catch {
    return { ok: false, said: 'No answer from your Mac. The terminal may still be open.' };
  }
}

/** The size is sent as it is; the Mac keeps the newest one, so a missed call costs nothing. */
export function resizeTerminal(id: string, cols: number, rows: number): void {
  void call(`/api/phone/terminal/${id}/resize`, { method: 'POST', body: JSON.stringify({ cols, rows }), limitMs: 10_000 }).catch(() => undefined);
}

export type SendOutcome = 'ok' | 'line' | 'gone' | 'ended' | { expected: number };

async function sendInput(id: string, seq: number, data: string): Promise<SendOutcome> {
  try {
    const { status, body } = await call(`/api/phone/terminal/${id}/input`, { method: 'POST', body: JSON.stringify({ data, seq }), limitMs: SEND_LIMIT_MS });
    if (status === 200) return 'ok';
    if (status === 409 && typeof body?.expected === 'number') return { expected: body.expected };
    if (status === 404) return 'gone';
    // The shell has ended: its exit comes on the stream, which shows the code.
    if (status === 409) return 'ended';
    return 'line';
  } catch {
    return 'line';
  }
}

export interface TypingHandlers {
  /** True while typing is held back because the line is down. */
  onWaiting: (waiting: boolean) => void;
  /** The shell is gone or has ended; nothing more is sent. */
  onGone: () => void;
}

/**
 * Sends typing one request at a time, in order. Keys typed within a few milliseconds go in one request. A request that the
 * line drops is sent again under the same number, so it is applied once.
 */
export class TypingQueue {
  private pending = '';
  private seq: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private flying = false;
  private tries = 0;
  private gone = false;
  private handlers: TypingHandlers;

  constructor(private readonly id: string, startSeq: number, handlers: TypingHandlers) {
    this.seq = startSeq;
    this.handlers = handlers;
  }

  get waiting(): boolean {
    return this.pending.length > 0 && (this.retry !== undefined || this.tries > 0);
  }

  setHandlers(handlers: TypingHandlers): void {
    this.handlers = handlers;
  }

  type(data: string): void {
    if (this.gone || !data) return;
    this.pending += data;
    this.schedule(TYPE_DELAY_MS);
  }

  /** Sends what is waiting now, instead of after the short delay. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    clearTimeout(this.retry);
    this.retry = undefined;
    void this.send();
  }

  private schedule(ms: number): void {
    if (this.timer || this.flying || this.retry || this.gone) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.send();
    }, ms);
  }

  private async send(): Promise<void> {
    if (this.flying || this.gone || !this.pending) return;
    const part = this.pending.slice(0, PART_CHARS);
    const seq = this.seq + 1;
    this.flying = true;
    const outcome = await sendInput(this.id, seq, part);
    this.flying = false;
    if (outcome === 'ok') {
      this.seq = seq;
      this.pending = this.pending.slice(part.length);
      this.tries = 0;
      this.handlers.onWaiting(false);
      this.schedule(0);
    } else if (outcome === 'gone') {
      this.gone = true;
      this.pending = '';
      this.handlers.onGone();
    } else if (outcome === 'ended') {
      this.gone = true;
      this.pending = '';
      this.handlers.onWaiting(false);
    } else if (typeof outcome === 'object') {
      // The Mac is at another number (a reload, or an earlier request arrived late). Carry on from its number.
      this.seq = outcome.expected - 1;
      this.schedule(0);
    } else {
      this.handlers.onWaiting(true);
      const wait = BACKOFF_MS[Math.min(this.tries, BACKOFF_MS.length - 1)];
      this.tries += 1;
      this.retry = setTimeout(() => {
        this.retry = undefined;
        void this.send();
      }, wait);
    }
  }

  dispose(): void {
    clearTimeout(this.timer);
    clearTimeout(this.retry);
  }
}

const queues = new Map<string, TypingQueue>();

/** One queue per terminal, kept while the pane is left and come back, so typing that waits is still sent. */
export function typingFor(id: string, startSeq: number, handlers: TypingHandlers): TypingQueue {
  const known = queues.get(id);
  if (known) {
    known.setHandlers(handlers);
    return known;
  }
  const queue = new TypingQueue(id, startSeq, handlers);
  queues.set(id, queue);
  return queue;
}

export function forgetTyping(id: string): void {
  queues.get(id)?.dispose();
  queues.delete(id);
}
