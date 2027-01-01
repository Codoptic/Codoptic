import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WRITER_WAIT_MS, waitForWriters } from '../writerWait';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the create call waits for its writers at most five minutes', () => {
  it('returns at five minutes while one writer never ends, and does not stop it', async () => {
    const never = new Promise<void>(() => undefined);
    let ended = false;
    const end = waitForWriters(Promise.all([never]).then(() => (ended = true)), { limitMs: WRITER_WAIT_MS });
    const seen = vi.fn();
    void end.then(seen);
    await vi.advanceTimersByTimeAsync(WRITER_WAIT_MS - 1);
    expect(seen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(end).resolves.toBe('limit');
    expect(ended).toBe(false);
  });

  it('returns at once when every writer has ended, as it does today', async () => {
    const quick = [new Promise<void>((resolve) => setTimeout(resolve, 60_000)), new Promise<void>((resolve) => setTimeout(resolve, 60_000))];
    const end = waitForWriters(Promise.all(quick), { limitMs: WRITER_WAIT_MS });
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(end).resolves.toBe('done');
  });

  it('returns at once on a note from the person during the wait', async () => {
    const never = new Promise<void>(() => undefined);
    const note = new Promise<void>((resolve) => setTimeout(resolve, 2 * 60_000));
    const end = waitForWriters(never, { limitMs: WRITER_WAIT_MS, steer: note });
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await expect(end).resolves.toBe('steer');
  });
});

describe('a writer that rejects has ended', () => {
  it('ends the wait as done, and leaves the rejection to its caller', async () => {
    const failed = Promise.reject(new Error('provider gave out'));
    const end = waitForWriters(failed, { limitMs: WRITER_WAIT_MS });
    await expect(end).resolves.toBe('done');
  });
});
