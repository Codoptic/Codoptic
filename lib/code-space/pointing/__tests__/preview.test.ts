/**
 * The address of the running app, as the project's own server printed it, and opening it in a shared tab. The browser is a
 * fake driver; a server is a fake terminal.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserDriver } from '@/lib/browser-bridge/types';

vi.mock('@/lib/browser-bridge/session', () => ({ pickDriver: vi.fn() }));
vi.mock('@/lib/browser-bridge/bridge', () => ({ linkStatus: vi.fn(() => ({ connected: true, paused: false, extension: '1.6.0', profiles: 1 })) }));

import { pickDriver } from '@/lib/browser-bridge/session';
import { startDevServer } from '@/lib/code-space/runtime/screenCheck/devServer';
import { forgetPreview, knownPreview, rememberPreview } from '../preview';
import { NO_ADDRESS_MESSAGE, openPreview } from '../session';

let calls: Array<[string, Record<string, unknown>]> = [];
let openFails = false;

beforeEach(() => {
  calls = [];
  openFails = false;
  rememberPreview('http://127.0.0.1:1');
  rememberPreview('http://localhost:1');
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

describe('the address of the running app', () => {
  it('remembers the last local address, and keeps no other', () => {
    expect(knownPreview()?.origin).toBe('http://localhost:1');
    rememberPreview('https://app.example.com');
    expect(knownPreview()?.origin).toBe('http://localhost:1');
  });

  it('is recorded when a server the project starts prints its address', async () => {
    const terminal = {
      runStreaming: (_c: unknown, _r: string, onChunk: (chunk: { chunk: string }) => void, signal: AbortSignal) =>
        new Promise((resolve) => {
          onChunk({ chunk: 'ready - started server on http://localhost:4321\n' });
          signal.addEventListener('abort', () => resolve({ command: 'x', status: 'skipped', output: '', durationMs: 1 }));
        }),
    } as never;
    const started = await startDevServer({ terminal, root: '/x', command: { kind: 'script', command: 'npm', args: ['run', 'dev'], reason: 'test' } });
    if (started.ok) await started.stop();
    expect(knownPreview()?.origin).toBe('http://localhost:4321');
  });
});

describe('opening the preview', () => {
  it('opens the remembered address as a tab Codoptic may use, through the browser bridge', async () => {
    expect(await openPreview()).toEqual({ ok: true, tabId: 21, host: 'localhost:1' });
    expect(calls).toEqual([['open', { url: 'http://localhost:1' }]]);
  });

  it('says what to do when no address is known yet', async () => {
    forgetPreview();
    expect(knownPreview()).toBeNull();
    expect(await openPreview()).toEqual({ error: NO_ADDRESS_MESSAGE });
    expect(calls).toEqual([]);
  });

  it('says so when the browser refuses to open it', async () => {
    openFails = true;
    expect(await openPreview()).toEqual({ error: 'The browser refused.' });
  });
});
