import { describe, expect, it } from 'vitest';
import { withRetry, type RetryError } from '../retry';

/** Runs one call that is rate limited with the given Retry-After, and returns the wait the retry would make. */
async function waitFor(opts: { maxStatedWaitMs?: number }): Promise<number> {
  const controller = new AbortController();
  let waited = -1;
  const rateLimited = async () => {
    const err: RetryError = Object.assign(new Error('429 Too Many Requests'), { status: 429, retryAfterMs: 300_000 });
    throw err;
  };
  await expect(
    withRetry(rateLimited, {
      ...opts,
      signal: controller.signal,
      onRetry: ({ delayMs }) => {
        waited = delayMs;
        // Stop at the wait: the test reads it, and does not sleep through it.
        controller.abort();
      },
    }),
  ).rejects.toThrow();
  return waited;
}

describe('withRetry honours a stated Retry-After', () => {
  it('cuts a stated wait to the one-minute cap by default, as attended runs always have', async () => {
    expect(await waitFor({})).toBe(60_000);
  });

  it('keeps a stated wait in full when the caller allows it (an unattended run)', async () => {
    expect(await waitFor({ maxStatedWaitMs: 600_000 })).toBe(300_000);
  });
});
