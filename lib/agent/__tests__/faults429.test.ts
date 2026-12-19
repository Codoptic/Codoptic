import { describe, expect, it } from 'vitest';
import { withRetry } from '../providers/retry';

// Fault F4 (benchmark spec 2): a 429 storm. The number of attempts is bounded, and the failure is a plain error the run
// can report, not a hang.

function rateLimited(): Error {
  return Object.assign(new Error('429 Too Many Requests'), { status: 429, retryAfter: 1 });
}

describe('fault F4: a 429 storm is bounded', () => {
  it('stops after the bounded number of attempts and reports the error', async () => {
    let attempts = 0;
    const started = Date.now();
    await expect(withRetry(async () => {
      attempts += 1;
      throw rateLimited();
    }, { baseDelayMs: 1, capDelayMs: 2 })).rejects.toThrow(/429/);
    // Bound set by decision: the default retry budget is 9 attempts (8 plus one timeout retry). The benchmark spec's
    // earlier bound of 6 was changed to 9 (audit F4).
    expect(attempts).toBeLessThanOrEqual(9);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 20_000);
});
