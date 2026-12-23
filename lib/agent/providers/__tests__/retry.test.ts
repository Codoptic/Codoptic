import { describe, expect, it, vi } from 'vitest';
import { defaultIsRetryable, withRetry } from '../retry';

const err = (message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), extra);

describe('defaultIsRetryable', () => {
  it('lets a known status decide, ignoring scary words in the body', () => {
    expect(defaultIsRetryable(err('invalid request: timeout must be positive', { status: 400 }))).toBe(false);
    expect(defaultIsRetryable(err('rate limit docs at …', { status: 401 }))).toBe(false);
    expect(defaultIsRetryable(err('upstream', { status: 503 }))).toBe(true);
    expect(defaultIsRetryable(err('slow down', { status: 429 }))).toBe(true);
    expect(defaultIsRetryable(err('slow', { status: 408 }))).toBe(true);
  });

  it('treats quota exhaustion and aborts as permanent', () => {
    expect(defaultIsRetryable(err('You exceeded your current quota (insufficient_quota)', { status: 429 }))).toBe(false);
    expect(defaultIsRetryable(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBe(false);
  });

  it('only retries TypeErrors that look like network failures', () => {
    expect(defaultIsRetryable(new TypeError('fetch failed'))).toBe(true);
    expect(defaultIsRetryable(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false);
  });

  it('falls back to message sniffing only without a status', () => {
    expect(defaultIsRetryable(err('HTTP 502 Bad Gateway'))).toBe(true);
    expect(defaultIsRetryable(err('socket hang up'))).toBe(true);
    expect(defaultIsRetryable(err('schema validation failed'))).toBe(false);
  });
});

describe('stalled request retries', () => {
  it('retries a timed-out request once, not eight times', async () => {
    let calls = 0;
    const stalled = Object.assign(new Error('freerouter request timed out'), { status: 504, timedOut: true });
    await expect(
      withRetry(async () => {
        calls += 1;
        throw stalled;
      }, { baseDelayMs: 1, capDelayMs: 1 }),
    ).rejects.toBe(stalled);
    expect(calls).toBe(2);
  });
});

describe('a wait the server states', () => {
  it('is kept, not cut to eight seconds', async () => {
    vi.useFakeTimers();
    try {
      const waits: number[] = [];
      let calls = 0;
      const run = withRetry(async () => {
        calls += 1;
        if (calls === 1) throw err('slow down', { status: 429, retryAfterMs: 45_000 });
        return 'ok';
      }, { cooldownKey: 'k', onRetry: ({ delayMs }) => waits.push(delayMs) });
      await vi.advanceTimersByTimeAsync(44_000);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await run).toBe('ok');
      expect(waits).toEqual([45_000]);
    } finally {
      vi.useRealTimers();
    }
  });
});
