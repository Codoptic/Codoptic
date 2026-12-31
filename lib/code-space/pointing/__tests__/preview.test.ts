/**
 * The address of the running app, kept per project folder, as the project's own server printed it, and opening it in a shared
 * tab. The browser is a fake driver; a server is a fake terminal. "Answers" is checked against real local listeners.
 */
import { createServer, type Server } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserDriver } from '@/lib/browser-bridge/types';

vi.mock('@/lib/browser-bridge/session', () => ({ pickDriver: vi.fn() }));
vi.mock('@/lib/browser-bridge/bridge', () => ({ linkStatus: vi.fn(() => ({ connected: true, paused: false, extension: '1.6.0', profiles: 1 })) }));

import { pickDriver } from '@/lib/browser-bridge/session';
import { startDevServer } from '@/lib/code-space/runtime/screenCheck/devServer';
import { answersLocally, forgetPreview, knownPreview, livePreview, rememberPreview } from '../preview';
import { NO_ADDRESS_MESSAGE, openPreview } from '../session';

const ROOT_A = path.resolve('/projects/alpha');
const ROOT_B = path.resolve('/projects/beta');
let calls: Array<[string, Record<string, unknown>]> = [];
let openFails = false;
const servers: Server[] = [];

/** A real local listener on a free port, as a running app is. */
function listen(): Promise<string> {
  return new Promise((resolve) => {
    const server = createServer();
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
  });
}

/** An origin with nothing listening on it: a port that was open a moment ago and is now closed. */
async function closedOrigin(): Promise<string> {
  const origin = await listen();
  await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
  return origin;
}

beforeEach(() => {
  calls = [];
  openFails = false;
  forgetPreview();
  vi.mocked(pickDriver).mockImplementation(() => ({
    browser: 'chrome', realInput: true,
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push([method, params]);
      if (method === 'open') {
        if (openFails) throw new Error('The browser refused.');
        return { tabId: 21, url: String(params.url), title: 'App' };
      }
      return {};
    },
    onTab: () => () => undefined,
  }) as BrowserDriver);
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe('the address of the running app', () => {
  it('keeps one address per project folder, so each project knows its own app', async () => {
    const a = await listen();
    const b = await listen();
    rememberPreview(ROOT_A, a);
    rememberPreview(ROOT_B, b);
    expect(knownPreview(ROOT_A)?.origin).toBe(a);
    expect(knownPreview(ROOT_B)?.origin).toBe(b);
    expect(knownPreview(path.resolve('/projects/gamma'))).toBeNull();
  });

  it('keeps only local addresses', () => {
    rememberPreview(ROOT_A, 'https://app.example.com');
    expect(knownPreview(ROOT_A)).toBeNull();
  });

  it('is recorded when a server the project starts prints its address', async () => {
    const terminal = {
      runStreaming: (_c: unknown, _r: string, onChunk: (chunk: { chunk: string }) => void, signal: AbortSignal) =>
        new Promise((resolve) => {
          onChunk({ chunk: 'ready - started server on http://localhost:4321\n' });
          signal.addEventListener('abort', () => resolve({ command: 'x', status: 'skipped', output: '', durationMs: 1 }));
        }),
    } as never;
    const started = await startDevServer({ terminal, root: ROOT_A, command: { kind: 'script', command: 'npm', args: ['run', 'dev'], reason: 'test' } });
    if (started.ok) await started.stop();
    expect(knownPreview(ROOT_A)?.origin).toBe('http://localhost:4321');
    expect(knownPreview(ROOT_B)).toBeNull();
  });

  it('offers an address only while something still answers on it', async () => {
    const live = await listen();
    rememberPreview(ROOT_A, live);
    expect(await livePreview(ROOT_A)).toMatchObject({ origin: live });
    const gone = await closedOrigin();
    rememberPreview(ROOT_B, gone);
    expect(await livePreview(ROOT_B)).toBe('down');
    expect(await livePreview(path.resolve('/projects/gamma'))).toBeNull();
  });

  it('decides quickly: a loopback address that does not answer is judged within a second', async () => {
    const gone = await closedOrigin();
    const started = Date.now();
    expect(await answersLocally(gone)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('opening the preview', () => {
  it('opens the address of the project that asked, and no other project\'s app', async () => {
    const a = await listen();
    const b = await listen();
    rememberPreview(ROOT_A, a);
    rememberPreview(ROOT_B, b);
    expect(await openPreview(ROOT_B)).toEqual({ ok: true, tabId: 21, host: `127.0.0.1:${new URL(b).port}` });
    expect(calls).toEqual([['open', { url: b }]]);
  });

  it('says what to do when the project has no address yet', async () => {
    expect(await openPreview(ROOT_A)).toEqual({ error: NO_ADDRESS_MESSAGE });
    expect(calls).toEqual([]);
  });

  it('does not open an address that no longer answers', async () => {
    rememberPreview(ROOT_A, await closedOrigin());
    expect(await openPreview(ROOT_A)).toEqual({ error: expect.stringMatching(/not running/) });
    expect(calls).toEqual([]);
  });

  it('says so when the browser refuses to open it', async () => {
    rememberPreview(ROOT_A, await listen());
    openFails = true;
    expect(await openPreview(ROOT_A)).toEqual({ error: 'The browser refused.' });
  });
});
