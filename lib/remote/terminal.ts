import { z } from 'zod';
import {
  attachPtyOutput,
  createPtySession,
  disposePtySession,
  listPtySessions,
  MAX_SESSIONS,
  readPtySession,
  resizePtySession,
  writePtySession,
  type PtyOutputEvent,
  type PtySession,
} from '@/lib/code-space/runtime/ptySessionManager';

/**
 * The phone's terminals. A phone sees, types in, resizes and closes only the shells it opened itself. An agent's shell and a
 * laptop panel's shell have no address here: asking for one gets the same answer as an id that does not exist.
 */

export const MAX_PHONE_TERMINALS = 6;
/** The most one paste may send, in bytes. */
export const PASTE_MAX_BYTES = 64 * 1024;
/** A paste of 64 KB, escaped as JSON, can run past the 64 KB route limit, so input takes the gateway's own 256 KB. */
export const TERMINAL_BODY_BYTES = 256 * 1024;
const HEARTBEAT_MS = 15_000;
const RETRY_MS = 2_000;

export const TerminalOpen = z.strictObject({
  requestId: z.string().min(8).max(64),
  project: z.string().min(1).max(200),
  cols: z.number().int().min(2).max(500).optional(),
  rows: z.number().int().min(1).max(200).optional(),
});
export const TerminalClose = z.strictObject({ requestId: z.string().min(8).max(64) });
export const TerminalInput = z.strictObject({ data: z.string().max(PASTE_MAX_BYTES), seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });
export const TerminalResize = z.strictObject({ cols: z.number().int().min(2).max(500), rows: z.number().int().min(1).max(200) });

export interface TerminalInfo {
  id: string;
  started: number;
  /** The last line on the screen, with colour codes removed. Empty when nothing has been printed. */
  lastLine: string;
  /** The last input number this terminal applied, so a reloaded page carries on from it. */
  inputSeq: number;
}

export type OpenResult = { ok: true; said: string; terminal: TerminalInfo } | { ok: false; code: string; said: string };

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

function lastLineOf(session: PtySession): string {
  const tail = readPtySession(session.id, 4_000)?.output ?? '';
  const lines = tail.replace(ANSI, '').split(/\r\n|\n|\r/).map((line) => line.trim()).filter(Boolean);
  return (lines.at(-1) ?? '').slice(0, 200);
}

function infoOf(session: PtySession): TerminalInfo {
  return { id: session.id, started: session.createdAt, lastLine: lastLineOf(session), inputSeq: session.phoneInputSeq };
}

/** The terminal only when this phone opened it. Anything else is "not found", so no other terminal is confirmed to exist. */
export function ownPhoneTerminal(phoneId: string, id: string): PtySession | null {
  const session = listPtySessions().find((item) => item.id === id);
  return session && session.phoneId === phoneId ? session : null;
}

function phoneTerminalsOf(phoneId: string): PtySession[] {
  return listPtySessions().filter((session) => session.phoneId === phoneId);
}

/** This phone's open terminals in one project, oldest first. `root` is the project's folder, already resolved on this Mac. */
export function listPhoneTerminals(phoneId: string, root: string): TerminalInfo[] {
  return phoneTerminalsOf(phoneId)
    .filter((session) => session.rootPath === root)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(infoOf);
}

export function openPhoneTerminal(phoneId: string, root: string, name: string, cols = 80, rows = 24): OpenResult {
  if (phoneTerminalsOf(phoneId).length >= MAX_PHONE_TERMINALS) {
    return { ok: false, code: 'limit', said: `${MAX_PHONE_TERMINALS} terminals are already open from your phone. Close one to open another.` };
  }
  // Making room would close the shell used least, and that can be an agent's server at work.
  if (listPtySessions().filter((session) => session.exitedAt === undefined).length >= MAX_SESSIONS) return { ok: false, code: 'limit', said: 'Your Mac has as many terminals open as it can. Close one first.' };
  try {
    const session = createPtySession(root, cols, rows, undefined, phoneId);
    return { ok: true, said: `Opened a terminal in ${name}.`, terminal: infoOf(session) };
  } catch {
    return { ok: false, code: 'not_possible', said: 'The terminal could not be started on your Mac.' };
  }
}

export function closePhoneTerminal(phoneId: string, id: string): OpenResult | { ok: true; said: string } {
  if (!ownPhoneTerminal(phoneId, id)) return { ok: false, code: 'gone', said: 'That terminal is no longer open.' };
  disposePtySession(id);
  return { ok: true, said: 'Closed the terminal.' };
}

/** Ends every shell a phone opened, when that phone is removed. */
export function endPhoneTerminals(phoneId: string): void {
  for (const session of phoneTerminalsOf(phoneId)) disposePtySession(session.id);
}

export type InputOutcome = { status: 200; seq: number } | { status: 404 | 409 | 413; said: string; expected?: number };

/**
 * Writes one piece of typing once. A number already applied is a repeat (the line dropped before the answer came back), so it
 * is answered as done and not written again. A number that skips one is refused, so the phone sends the missing one first.
 */
export function sendPhoneInput(phoneId: string, id: string, seq: number, data: string): InputOutcome {
  const session = ownPhoneTerminal(phoneId, id);
  if (!session) return { status: 404, said: 'That terminal is no longer open.' };
  if (Buffer.byteLength(data, 'utf8') > PASTE_MAX_BYTES) return { status: 413, said: 'That is too much to send at once. Send it in parts.' };
  if (seq <= session.phoneInputSeq) return { status: 200, seq: session.phoneInputSeq };
  if (seq !== session.phoneInputSeq + 1) return { status: 409, said: 'Some typing did not arrive in order. Send it again.', expected: session.phoneInputSeq + 1 };
  if (session.exitedAt !== undefined) return { status: 409, said: 'That shell has ended. Start again.' };
  session.phoneInputSeq = seq;
  writePtySession(id, data);
  return { status: 200, seq };
}

export function resizePhoneTerminal(phoneId: string, id: string, cols: number, rows: number): boolean {
  if (!ownPhoneTerminal(phoneId, id)) return false;
  return resizePtySession(id, cols, rows);
}

/** Frames one server-sent event. The id is the output position after it, which is what a reconnect asks from. */
export function frame(event: string, id: number, payload: Record<string, unknown>): string {
  return `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

/** The output position a reconnect asks from: Last-Event-ID, else ?after=. Anything else means a fresh start. */
export function parseAfter(lastEventId: string | null, query: string | null): number | null {
  const raw = lastEventId ?? query;
  return raw !== null && /^\d{1,15}$/.test(raw) ? Number(raw) : null;
}

/**
 * Server-sent output for one of this phone's terminals. A reconnect with `after` gets only what it missed; if that is no
 * longer kept, a reset event comes first and then everything still kept. The stream never ends the shell.
 */
export function phoneTerminalStream(phoneId: string, id: string, after: number | null, signal: AbortSignal): Response | null {
  if (!ownPhoneTerminal(phoneId, id)) return null;
  const encoder = new TextEncoder();
  let closed = false;
  let detach: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let stop = (): void => undefined;

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        if (!closed) controller.enqueue(encoder.encode(text));
      };
      stop = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        detach?.();
        try {
          controller.close();
        } catch {
          // Already closed by the other side.
        }
      };
      const onEvent = (event: PtyOutputEvent) => {
        if (event.kind === 'data') {
          write(frame('output', event.end, { text: event.chunk }));
          return;
        }
        write(frame('exit', event.end, { code: event.code }));
        stop();
      };
      // Reading the kept output and listening for more happen in one step, so no output is missed or sent twice.
      const attached = attachPtyOutput(id, after, onEvent);
      write(`retry: ${RETRY_MS}\n\n`);
      if (!attached) return stop();
      detach = attached.detach;
      if (attached.reset) write(frame('reset', attached.end, { from: attached.start }));
      if (attached.text) write(frame('output', attached.end, { text: attached.text }));
      if (attached.exited) {
        write(frame('exit', attached.end, { code: attached.exitCode ?? null }));
        return stop();
      }
      heartbeat = setInterval(() => write(': heartbeat\n\n'), HEARTBEAT_MS);
      signal.addEventListener('abort', stop, { once: true });
    },
    cancel() {
      stop();
    },
  });

  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
