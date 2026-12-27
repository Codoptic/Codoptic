import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_MS, answerLimitFor, merge, send, TRIES } from '../connection';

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
      // Past the limit for this small body, which adds a few milliseconds.
      await vi.advanceTimersByTimeAsync(ANSWER_MS + 100);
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

  it('gives a large message the time its body needs on a slow line', async () => {
    const bodies = silentLine();
    // 300 KB of words is about ten seconds more at 30 KB a second.
    expect(answerLimitFor(300_000)).toBe(ANSWER_MS + 10_000);
    const done = send('act', { do: 'say', runId: 'r', text: 'x'.repeat(300_000) });
    await vi.advanceTimersByTimeAsync(ANSWER_MS + 9_000);
    expect(bodies).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(bodies).toHaveLength(2);
    expect(new Set(bodies.map((body) => body.requestId)).size).toBe(1);
    void done;
  });

  it('returns the Mac’s answer as soon as it comes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, said: 'Approved.' })));
    await expect(send('act', { do: 'approve', toolCallId: 'a' })).resolves.toEqual({ ok: true, said: 'Approved.' });
  });
});

it('keeps the first steps of a long run when a later step changes', () => {
  const step = (id: number, text = `step ${id}`) => ({ id: `i${id}`, kind: 'tool', text }) as never;
  const items = Array.from({ length: 300 }, (_, index) => step(index));
  const merged = merge(items, [step(299, 'changed')]);
  expect(merged).toHaveLength(300);
  expect(merged[0]).toMatchObject({ id: 'i0' });
  expect(merged[299]).toMatchObject({ id: 'i299', text: 'changed' });
});
