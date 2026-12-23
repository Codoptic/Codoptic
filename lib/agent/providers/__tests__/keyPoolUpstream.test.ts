import { describe, expect, it } from 'vitest';
import { KeyPool } from '../keyPool';

async function benchedFor(message: string): Promise<number> {
  const pool = new KeyPool('upstream-test', ['k1']);
  const lease = await pool.acquire();
  lease.release({ status: 429, retryAfterMs: 120_000, error: Object.assign(new Error(message), { status: 429 }) });
  const started = Date.now();
  return pool
    .acquire({ maxWaitMs: 0 })
    .then(() => 0)
    .catch((error: { retryAfterMs?: number }) => (error.retryAfterMs ?? 0) + (Date.now() - started) * 0);
}

describe('a 429 from a gateway', () => {
  it('benches the key only briefly when the upstreams are out of quota', async () => {
    expect(await benchedFor('Upstream quota is temporarily exhausted')).toBeLessThanOrEqual(30_000);
  });

  it('honours the wait when the key itself is limited', async () => {
    expect(await benchedFor('Gateway quota is exhausted')).toBeGreaterThan(60_000);
  });
});
