import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_MS, send, TRIES } from '../connection';

/** A line that never answers: each request waits until the phone gives up on it. */
function silentLine() {
  const bodies: Array<{ requestId: string }> = [];
  vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('gave up', 'AbortError'))));
  }));
  return bodies;
}

describe('a press on a weak line', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('ends after its time limit instead of spinning, under one name for every try', async () => {
    const bodies = silentLine();
    const done = send('act', { do: 'approve', toolCallId: 'a' });
    for (let attempt = 0; attempt < TRIES; attempt++) {
      await vi.advanceTimersByTimeAsync(ANSWER_MS);
      if (attempt < TRIES - 1) await vi.advanceTimersByTimeAsync(800 * (attempt + 1));
    }
    const result = await done;
    expect(result).toMatchObject({ ok: false, code: 'no_line' });
    expect(bodies).toHaveLength(TRIES);
    expect(new Set(bodies.map((body) => body.requestId)).size).toBe(1);
  });

  it('gives up no later than the limit for each try', async () => {
    silentLine();
    const done = send('act', { do: 'say', runId: 'r', text: 'hi' });
    await vi.advanceTimersByTimeAsync(ANSWER_MS - 1);
    let settled = false;
    void done.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  it('returns the Mac’s answer as soon as it comes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, said: 'Approved.' })));
    await expect(send('act', { do: 'approve', toolCallId: 'a' })).resolves.toEqual({ ok: true, said: 'Approved.' });
  });
});
