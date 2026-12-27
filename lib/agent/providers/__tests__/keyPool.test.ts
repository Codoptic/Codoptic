import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEnvFile } from '../envFile';
import { collectPoolKeys, KeyPool, KeyPoolExhaustedError, resetKeyPools, withKeyRotation, getKeyPool } from '../keyPool';

function httpError(status: number, retryAfterMs?: number): Error & { status: number; retryAfterMs?: number } {
  const err = new Error(`${status} upstream`) as Error & { status: number; retryAfterMs?: number };
  err.status = status;
  err.retryAfterMs = retryAfterMs;
  return err;
}

afterEach(() => {
  resetKeyPools();
  vi.useRealTimers();
});

describe('parseEnvFile', () => {
  it('strips single and double quotes, export prefixes and trailing comments', () => {
    const env = parseEnvFile(
      [
        "NVIDIA_NIM_API_KEY_1='nvapi-abc'",
        'export FREE_ROUTER_API_KEY_2="sk-fr-x"',
        'PLAIN=value # comment',
        'HASH_INSIDE="a#b"',
        '# full comment',
        'EMPTY=',
        'bad line',
      ].join('\n'),
    );
    expect(env).toEqual({
      NVIDIA_NIM_API_KEY_1: 'nvapi-abc',
      FREE_ROUTER_API_KEY_2: 'sk-fr-x',
      PLAIN: 'value',
      HASH_INSIDE: 'a#b',
      EMPTY: '',
    });
  });
});

describe('a model that is full at NVIDIA', () => {
  it('rests that model on that key for a moment, and leaves the key to other models', async () => {
    vi.useFakeTimers();
    const pool = new KeyPool('nvidia', ['a']);
    (await pool.acquire({ model: 'super' })).release({ error: httpError(429) });
    expect((await pool.acquire({ model: 'lightning', maxWaitMs: 0 })).key).toBe('a');
    await expect(pool.acquire({ model: 'super', maxWaitMs: 0 })).rejects.toMatchObject({ status: 429 });
    const later = pool.acquire({ model: 'super' });
    await vi.advanceTimersByTimeAsync(4_100);
    expect((await later).key).toBe('a');
  });

  it('rests the whole key when a time to wait is named', async () => {
    const pool = new KeyPool('nvidia', ['a']);
    (await pool.acquire({ model: 'super' })).release({ error: httpError(429, 30_000) });
    await expect(pool.acquire({ model: 'lightning', maxWaitMs: 0 })).rejects.toMatchObject({ status: 429 });
  });
});

describe('collectPoolKeys', () => {
  it('collects base and numbered slots in order, skipping blanks, duplicates and placeholders', () => {
    const keys = collectPoolKeys(['FREE_ROUTER_API_KEY', 'FREEROUTER_API_KEY'], {
      FREE_ROUTER_API_KEY: 'k0',
      FREE_ROUTER_API_KEY_1: 'k1',
      FREE_ROUTER_API_KEY_2: '',
      FREE_ROUTER_API_KEY_3: 'k0',
      FREE_ROUTER_API_KEY_12: 'k12',
      FREEROUTER_API_KEY: 'openai-api-key',
    });
    expect(keys).toEqual(['k0', 'k1', 'k12']);
  });
});

describe('KeyPool rotation', () => {
  it('round-robins across healthy keys', async () => {
    const pool = new KeyPool('t', ['a', 'b', 'c']);
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      const lease = await pool.acquire();
      seen.push(lease.key);
      lease.release();
    }
    expect(seen).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
  });

  it('rotates past a revoked key (401) and never reuses it', async () => {
    const pool = new KeyPool('t', ['dead', 'live']);
    const calls: string[] = [];
    const result = await withKeyRotation(pool, async (key) => {
      calls.push(key);
      if (key === 'dead') throw httpError(401);
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(calls).toEqual(['dead', 'live']);
    expect(pool.snapshot().find((s) => s.slot === 1)?.state).toBe('invalid');
    const next = await withKeyRotation(pool, async (key) => key);
    expect(next).toBe('live');
  });

  it('benches a rate-limited key and keeps serving on the others', async () => {
    const pool = new KeyPool('t', ['a', 'b']);
    await expect(
      withKeyRotation(pool, async (key) => {
        if (key === 'a') throw httpError(429, 60_000);
        return key;
      }),
    ).resolves.toBe('b');
    expect(pool.snapshot()[0]?.state).toBe('benched');
    const lease = await pool.acquire();
    expect(lease.key).toBe('b');
    lease.release();
  });

  it('returns caller errors (400) at once without trying other keys', async () => {
    const pool = new KeyPool('t', ['a', 'b']);
    const fn = vi.fn(async () => {
      throw httpError(400);
    });
    await expect(withKeyRotation(pool, fn)).rejects.toMatchObject({ status: 400 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('throws a 401 pool error when every key is invalid', async () => {
    const pool = new KeyPool('t', ['a']);
    await expect(withKeyRotation(pool, async () => Promise.reject(httpError(401)))).rejects.toMatchObject({ status: 401 });
    await expect(pool.acquire()).rejects.toBeInstanceOf(KeyPoolExhaustedError);
  });

  it('caps in-flight requests per key and queues the rest', async () => {
    const pool = new KeyPool('t', ['a'], { maxConcurrencyPerKey: 1 });
    const first = await pool.acquire();
    let secondResolved = false;
    const second = pool.acquire().then((lease) => {
      secondResolved = true;
      return lease;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(secondResolved).toBe(false);
    first.release();
    const lease = await second;
    expect(lease.key).toBe('a');
    lease.release();
  });

  it('honours abort while waiting for a slot', async () => {
    const pool = new KeyPool('t', ['a'], { maxConcurrencyPerKey: 1 });
    const held = await pool.acquire();
    const controller = new AbortController();
    const waiting = pool.acquire({ signal: controller.signal });
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    held.release();
  });

  it('builds the provider pool with the explicit key first', () => {
    process.env.FREE_ROUTER_API_KEY_1 = 'env-1';
    process.env.FREE_ROUTER_API_KEY_2 = 'env-2';
    try {
      const pool = getKeyPool('freerouter', { explicitKey: 'env-2' });
      expect(pool.keys()).toEqual(['env-2', 'env-1']);
      expect(pool.maxConcurrencyPerKey).toBe(2);
    } finally {
      delete process.env.FREE_ROUTER_API_KEY_1;
      delete process.env.FREE_ROUTER_API_KEY_2;
    }
  });
});

describe('KeyPool.reconcile', () => {
  it('keeps in-flight accounting correct when keys are reordered while a lease is held', async () => {
    const pool = new KeyPool('t', ['k1', 'k2'], { maxConcurrencyPerKey: 1 });
    const lease = await pool.acquire();
    pool.reconcile(['k2', 'k1']);
    lease.release();
    expect(pool.snapshot().map((s) => s.inFlight)).toEqual([0, 0]);
    // Both keys are immediately usable again (a stuck counter would leave one "busy").
    const a = await pool.acquire({ maxWaitMs: 50 });
    const b = await pool.acquire({ maxWaitMs: 50 });
    expect(new Set([a.key, b.key])).toEqual(new Set(['k1', 'k2']));
  });
});

describe('per-key model entitlement (NIM "Function not found for account")', () => {
  it('skips a key for a model it answered 404 for, keeps it for other models, and rotates to an entitled key', async () => {
    const pool = new KeyPool('nim-test', ['k1', 'k2', 'k3']);
    const calls: string[] = [];
    const result = await withKeyRotation(
      pool,
      async (key) => {
        calls.push(key);
        if (key !== 'k3') throw httpError(404);
        return 'ultra-ok';
      },
      { model: 'ultra' },
    );
    expect(result).toBe('ultra-ok');
    expect(calls).toEqual(['k1', 'k2', 'k3']);
    expect(pool.entitledSlots('ultra')).toEqual([3]);
    expect(pool.entitledSlots('super')).toEqual([1, 2, 3]);
    // The next call for the same model goes straight to the entitled key.
    const second: string[] = [];
    await withKeyRotation(pool, async (key) => (second.push(key), 'ok'), { model: 'ultra' });
    expect(second).toEqual(['k3']);
  });

  it('a gateway with no upstream for one model blocks that model on the key, not the key (rescue waited 10 s)', async () => {
    const pool = new KeyPool('fr-test', ['k1']);
    const lease = await pool.acquire({ model: 'ultra' });
    lease.release({ error: Object.assign(new Error('429 No eligible upstream model is currently available'), { status: 429 }) });
    expect(pool.entitledSlots('ultra')).toEqual([]);
    // Another model gets the key at once.
    const other = await pool.acquire({ model: 'fr-code', maxWaitMs: 50 });
    expect(other.key).toBe('k1');
    other.release();
    // A plain rate limit still benches the key.
    const limited = await pool.acquire({ model: 'fr-code' });
    limited.release({ error: Object.assign(new Error('429 Too Many Requests'), { status: 429 }) });
    await expect(pool.acquire({ model: 'other', maxWaitMs: 50 })).rejects.toBeTruthy();
  });

  it('reports the model as unavailable (404, not retried on other keys) when no key can call it', async () => {
    const pool = new KeyPool('nim-test', ['k1', 'k2']);
    await expect(withKeyRotation(pool, async () => Promise.reject(httpError(404)), { model: 'ultra' })).rejects.toMatchObject({ status: 404 });
    const err = await pool.acquire({ model: 'ultra' }).catch((e) => e);
    expect(err).toBeInstanceOf(KeyPoolExhaustedError);
    expect(err).toMatchObject({ status: 404, code: 'model_not_entitled' });
  });

  it('without a model, a 404 is still a caller error and is not rotated', async () => {
    const pool = new KeyPool('fr-test', ['k1', 'k2']);
    const calls: string[] = [];
    await expect(withKeyRotation(pool, async (key) => (calls.push(key), Promise.reject(httpError(404))))).rejects.toMatchObject({ status: 404 });
    expect(calls).toEqual(['k1']);
  });
});

describe('a swarm larger than the keys can carry', () => {
  it('queues for a busy key however long that takes, and still gives up when asked to', async () => {
    vi.useFakeTimers();
    try {
      const pool = new KeyPool('swarm', ['k1'], { maxConcurrencyPerKey: 1 });
      const lease = await pool.acquire();
      let got = false;
      const waiting = pool.acquire().then((next) => ((got = true), next));
      const short = expect(pool.acquire({ maxWaitMs: 1_000 })).rejects.toMatchObject({ status: 429 });
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      await short;
      expect(got).toBe(false);
      lease.release();
      await vi.advanceTimersByTimeAsync(10);
      expect((await waiting).key).toBe('k1');
    } finally {
      vi.useRealTimers();
    }
  });
});
