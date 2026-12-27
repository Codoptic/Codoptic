import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cacheKey, GENERAL_TTL_MS, getCached, NEWS_TTL_MS, putCached, resetSearchCache, ttlFor } from '../cache';

let state: string;
beforeEach(async () => {
  state = await mkdtemp(path.join(os.tmpdir(), 'search-cache-'));
  process.env.CODOPTIC_STATE_DIR = state;
  resetSearchCache();
});
afterEach(async () => {
  resetSearchCache();
  await rm(state, { recursive: true, force: true });
});

describe('search cache', () => {
  it('gives news-like searches 10 minutes and everything else 6 hours', () => {
    const now = Date.parse('2026-12-27T00:00:00Z');
    expect(ttlFor('2026-12-20', now)).toBe(NEWS_TTL_MS);
    expect(ttlFor('2025-01-01', now)).toBe(GENERAL_TTL_MS);
    expect(ttlFor(undefined, now)).toBe(GENERAL_TTL_MS);
  });

  it('returns a stored value until it expires, from memory and from disk', async () => {
    const key = cacheKey({ q: 'nextjs routing' });
    await putCached(key, { hits: [1] }, 1000, 0);
    expect(await getCached(key, 500)).toEqual({ hits: [1] });
    resetSearchCache();
    expect(await getCached(key, 500)).toEqual({ hits: [1] });
    expect(await getCached(key, 1500)).toBeUndefined();
  });

  it('keeps the query text out of file names', () => {
    expect(cacheKey({ q: 'secret words' })).toMatch(/^[0-9a-f]{64}$/);
  });
});
