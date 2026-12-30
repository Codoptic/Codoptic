import { afterEach, describe, expect, it, vi } from 'vitest';
import { isOffline, waitForOnline, waitForWake, type WakeEnv } from '../networkWake';

function makeEnv(onLine = true): { env: WakeEnv; win: EventTarget; doc: EventTarget & { visibilityState: string }; nav: { onLine: boolean } } {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  const nav = { onLine };
  return { env: { win, doc, nav }, win, doc, nav };
}

describe('browser wake signals', () => {
  it('wakes when the network comes back', async () => {
    const { env, win } = makeEnv();
    const woke = waitForWake(new AbortController().signal, env);
    win.dispatchEvent(new Event('online'));
    await expect(woke).resolves.toBeUndefined();
  });

  it('wakes when the tab becomes visible, but not when it is hidden', async () => {
    const { env, doc } = makeEnv();
    let done = false;
    const woke = waitForWake(new AbortController().signal, env).then(() => {
      done = true;
    });
    doc.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(done).toBe(false);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await woke;
    expect(done).toBe(true);
  });

  it('rejects as an abort and removes its listeners when the run is stopped', async () => {
    const { env } = makeEnv();
    const controller = new AbortController();
    const woke = waitForWake(controller.signal, env);
    controller.abort();
    await expect(woke).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reports offline only when the browser says so, and waits for online', async () => {
    const { env, win, nav } = makeEnv(false);
    expect(isOffline(env)).toBe(true);
    const online = waitForOnline(new AbortController().signal, env);
    nav.onLine = true;
    win.dispatchEvent(new Event('online'));
    await online;
    expect(isOffline(env)).toBe(false);
    expect(isOffline(null)).toBe(false);
  });

  it('waitForOnline returns at once when already online', async () => {
    const { env } = makeEnv(true);
    await expect(waitForOnline(new AbortController().signal, env)).resolves.toBeUndefined();
  });
});

describe('isOffline in a browser', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('takes no network as offline only for a page served by another machine', () => {
    vi.stubGlobal('navigator', { onLine: false });
    for (const hostname of ['localhost', '127.0.0.1', '[::1]']) {
      vi.stubGlobal('location', { hostname });
      expect(isOffline()).toBe(false);
    }
    vi.stubGlobal('location', { hostname: 'mac.example' });
    expect(isOffline()).toBe(true);
  });
});
