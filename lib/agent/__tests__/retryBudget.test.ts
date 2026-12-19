import { describe, expect, it } from 'vitest';
import { RetryBudget, withRetry } from '../providers/retry';

// One budget of attempts per model call, shared by the stream attempt and the non-stream retries (audit tool-loop F7).

function serverError(): Error {
  return Object.assign(new Error('500 internal error'), { status: 500 });
}

describe('shared retry budget (F7)', () => {
  it('stops at the budget: nine attempts in all when nothing else has used it', async () => {
    const budget = new RetryBudget(9);
    let calls = 0;
    await expect(
      withRetry(async () => {
        calls += 1;
        throw serverError();
      }, { baseDelayMs: 1, capDelayMs: 2, retryBudget: budget }),
    ).rejects.toThrow(/500/);
    expect(calls).toBe(9);
    expect(budget.remaining()).toBe(0);
  });

  it('counts an attempt already made elsewhere against the same budget', async () => {
    const budget = new RetryBudget(9);
    expect(budget.take()).toBe(true); // for example, the stream attempt
    let calls = 0;
    await expect(
      withRetry(async () => {
        calls += 1;
        throw serverError();
      }, { baseDelayMs: 1, capDelayMs: 2, retryBudget: budget }),
    ).rejects.toThrow(/500/);
    expect(calls).toBe(8);
  });

  it('returns a success without spending more than it needs', async () => {
    const budget = new RetryBudget(9);
    let calls = 0;
    const value = await withRetry(async () => {
      calls += 1;
      if (calls < 3) throw serverError();
      return 'ok';
    }, { baseDelayMs: 1, capDelayMs: 2, retryBudget: budget });
    expect(value).toBe('ok');
    expect(calls).toBe(3);
    expect(budget.remaining()).toBe(6);
  });
});
