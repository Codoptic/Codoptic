import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { BrowserError } from './types';

/** A page's text and pictures fit well inside this; more than it is not one of our messages. */
const MAX_LINE = 48_000_000;
const CALL_TIMEOUT_MS = 45_000;

/** Calls and their answers, one JSON object to a line, over a file socket. The browser helper and the Mac helper both speak it. */
export class LineRpc {
  private readonly waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private nextId = 1;

  constructor(readonly socket: net.Socket, private readonly who: string, onEvent: (message: Record<string, unknown>) => void, onGone: () => void) {
    socket.setEncoding('utf8');
    let pieces: string[] = [];
    let size = 0;
    socket.on('data', (chunk: string) => {
      for (;;) {
        const end = chunk.indexOf('\n');
        if (end < 0) break;
        pieces.push(chunk.slice(0, end));
        this.receive(pieces.join(''), onEvent);
        pieces = [];
        size = 0;
        chunk = chunk.slice(end + 1);
      }
      pieces.push(chunk);
      size += chunk.length;
      if (size > MAX_LINE) socket.destroy();
    });
    const gone = () => {
      onGone();
      for (const call of [...this.waiting.values()]) call.reject(new BrowserError('gone', `${this.who} closed or lost its connection to Codoptic.`));
      this.waiting.clear();
    };
    socket.on('close', gone);
    socket.on('error', gone);
  }

  private receive(text: string, onEvent: (message: Record<string, unknown>) => void): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof message.event === 'string') return onEvent(message);
    const call = this.waiting.get(Number(message.id));
    const error = message.error as { code?: string; message?: string } | undefined;
    if (error) call?.reject(new BrowserError(String(error.code ?? 'failed'), String(error.message ?? `${this.who} could not do that.`)));
    else call?.resolve(message.result);
  }

  send<T>(method: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
      const stop = () => done(() => reject(new DOMException('Aborted', 'AbortError')));
      const timer = setTimeout(() => done(() => reject(new BrowserError('timeout', `${this.who} did not answer in time. Read again before repeating anything: it may have been done.`))), CALL_TIMEOUT_MS);
      const done = (finish: () => void) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        this.waiting.delete(id);
        finish();
      };
      signal?.addEventListener('abort', stop, { once: true });
      this.waiting.set(id, { resolve: (value) => done(() => resolve(value as T)), reject: (error) => done(() => reject(error)) });
      this.socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }
}

/** Listens on a file only this user can open. Null when another Codoptic with the same folder already does. */
export async function listenPrivately(file: string, onSocket: (socket: net.Socket) => void): Promise<net.Server | null> {
  if (process.platform === 'win32') return null;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(path.dirname(file), 0o700);
  // A file nobody answers on is left over from a crash.
  const taken = await new Promise<boolean>((resolve) => {
    const probe = net.connect(file);
    probe.on('connect', () => { probe.destroy(); resolve(true); });
    probe.on('error', () => resolve(false));
  });
  if (taken) return null;
  rmSync(file, { force: true });
  const server = net.createServer(onSocket);
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(file, resolve));
  chmodSync(file, 0o600);
  server.unref();
  return server;
}
