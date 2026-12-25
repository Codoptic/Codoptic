import { describe, it, expect, vi } from 'vitest';
import { providerFailureKind, withRetry } from '../providers/retry';

describe('withRetry', () => {
  it('returns immediately on success', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    const result = await withRetry(fn);
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries on 429 and eventually returns', async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      if (calls < 3) {
        const err: Error & { status?: number; retryAfterMs?: number } = new Error('Too Many Requests');
        err.status = 429;
        err.retryAfterMs = 10;
        throw err;
      }
      return 'finally ok';
    };
    const notices: Array<{ attempt: number; delayMs: number; reason: string }> = [];
    const result = await withRetry(fn, { onRetry: (n) => notices.push(n), baseDelayMs: 10, capDelayMs: 50 });
    expect(result).toBe('finally ok');
    expect(calls).toBe(3);
    expect(notices.length).toBeGreaterThanOrEqual(2);
    expect(notices[0]?.reason).toContain('429');
  });

  it('retries provider errors that only expose a transient message', async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      if (calls === 1) {
        throw new Error('500 The server had an error while processing your request. Sorry about that!');
      }
      return 'ok after provider hiccup';
    };
    const notices: Array<{ attempt: number; delayMs: number; reason: string }> = [];

    const result = await withRetry(fn, { onRetry: (n) => notices.push(n), baseDelayMs: 1, capDelayMs: 1 });

    expect(result).toBe('ok after provider hiccup');
    expect(calls).toBe(2);
    expect(notices[0]?.reason).toBe('HTTP 500');
  });

  it('retries transient network exception codes', async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      if (calls === 1) {
        const err: Error & { code?: string } = new Error('socket closed');
        err.code = 'ECONNRESET';
        throw err;
      }
      return 'ok after reset';
    };

    await expect(withRetry(fn, { baseDelayMs: 1, capDelayMs: 1 })).resolves.toBe('ok after reset');
    expect(calls).toBe(2);
  });

  it('throws non-retryable errors immediately', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('bad request'));
    await expect(
      withRetry(fn, {
        isRetryable: () => false,
      }),
    ).rejects.toThrow('bad request');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('aborts on signal', async () => {
    const ac = new AbortController();
    const fn = async () => {
      const err: Error & { status?: number } = new Error('rate limit');
      err.status = 429;
      throw err;
    };
    setTimeout(() => ac.abort(), 30);
    await expect(withRetry(fn, { signal: ac.signal, baseDelayMs: 50 })).rejects.toThrow();
  });

  it('waits as long as the server asks on a shared-key 429, and does not block a sibling call', async () => {
    const ac = new AbortController();
    const notices: Array<{ delayMs: number }> = [];
    const failing = async () => {
      const err: Error & { status?: number; retryAfterMs?: number } = new Error('Too Many Requests');
      err.status = 429;
      err.retryAfterMs = 60_000;
      throw err;
    };

    const first = withRetry(failing, {
      cooldownKey: 'openai:test:default',
      signal: ac.signal,
      onRetry: (notice) => {
        notices.push(notice);
        ac.abort();
      },
    });

    await expect(withRetry(async () => 'ok', { cooldownKey: 'openai:test:default' })).resolves.toBe('ok');
    await expect(first).rejects.toThrow();
    expect(notices[0]?.delayMs).toBe(60_000);
  });
});

describe('providerFailureKind', () => {
  it('names each provider outage from its fields, not its message', async () => {
    const withStatus = (status: number, message = 'x') => Object.assign(new Error(message), { status });
    expect(providerFailureKind(withStatus(429))).toBe('rate_limit');
    expect(providerFailureKind(withStatus(503))).toBe('upstream');
    expect(providerFailureKind(withStatus(404))).toBe('model_missing');
    expect(providerFailureKind(withStatus(402))).toBe('gateway_limit');
    expect(providerFailureKind(Object.assign(new Error('stalled'), { timedOut: true }))).toBe('no_first_token');
    expect(providerFailureKind(Object.assign(new Error('pool'), { code: 'key_pool_exhausted' }))).toBe('gateway_limit');
  });

  it('does not label an agent or programming error an outage, even when its message says rate limit', async () => {
    expect(providerFailureKind(new Error('429 rate limit in your own prose'))).toBeUndefined();
    expect(providerFailureKind(withStatusOf(400))).toBeUndefined();
    expect(providerFailureKind(new TypeError('x is not a function'))).toBeUndefined();
    expect(providerFailureKind(undefined)).toBeUndefined();
  });
});

function withStatusOf(status: number): Error {
  return Object.assign(new Error('bad request'), { status });
}
