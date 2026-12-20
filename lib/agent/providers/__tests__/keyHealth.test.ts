import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectPoolKeyEntries, getKeyPool, KeyPool, keyFingerprint, resetKeyPools, withKeyRotation } from '../keyPool';

// Live bug: FREE_ROUTER_API_KEY_1 answers 401 on every call, but each new process (a dev server restart, the headless CLI,
// every bench run) tried it again, and the run showed "Key #2 failed (401 ...); rotating." The pool forgot a rejected key
// when the process ended and again 30 minutes later. It now keeps the rejection on disk by a hash of the key, backs off
// further each time the key is rejected again, and names the variable to fix.

function httpError(status: number): Error & { status: number } {
  return Object.assign(new Error(`${status} invalid api key`), { status });
}

let stateDir: string;

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-keyhealth-'));
  vi.stubEnv('CODOPTIC_KEY_HEALTH_FILE', path.join(stateDir, 'key-health.json'));
  resetKeyPools();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  resetKeyPools();
  rmSync(stateDir, { recursive: true, force: true });
});

async function rejectOnce(pool: KeyPool, dead: string): Promise<string[]> {
  const calls: string[] = [];
  await withKeyRotation(pool, async (key) => {
    calls.push(key);
    if (key === dead) throw httpError(401);
    return 'ok';
  });
  return calls;
}

describe('a key the gateway rejected as invalid', () => {
  it('is skipped by the next process, without another call', async () => {
    expect(await rejectOnce(new KeyPool('freerouter', ['dead', 'live']), 'dead')).toEqual(['dead', 'live']);
    resetKeyPools(); // a new process: in-memory pools and health are gone, only the file remains
    const calls = await rejectOnce(new KeyPool('freerouter', ['dead', 'live']), 'dead');
    expect(calls).toEqual(['live']);
  });

  it('is stored by a hash only, in a file only the user can read', async () => {
    await rejectOnce(new KeyPool('freerouter', ['sk-fr-secret-value', 'live']), 'sk-fr-secret-value');
    const file = path.join(stateDir, 'key-health.json');
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain('sk-fr-secret-value');
    expect(JSON.parse(text)).toHaveProperty(keyFingerprint('sk-fr-secret-value'));
    expect(statSync(file).mode & 0o077).toBe(0);
  });

  it('backs off for longer each time it is rejected again, up to a day', async () => {
    vi.useFakeTimers({ now: 0 });
    const pool = new KeyPool('freerouter', ['dead', 'live']);
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      await rejectOnce(pool, 'dead');
      const slot = pool.snapshot().find((s) => s.slot === 1)!;
      expect(slot.state).toBe('invalid');
      waits.push(slot.retryInMs);
      vi.setSystemTime(Date.now() + slot.retryInMs + 1);
    }
    const minutes = waits.map((ms) => ms / 60_000);
    expect(minutes.slice(0, 4)).toEqual([30, 60, 120, 240]);
    expect(Math.max(...minutes)).toBe(24 * 60);
  });

  it('is trusted again once it works, so a key that was fixed upstream is not held back', async () => {
    vi.useFakeTimers({ now: 0 });
    const pool = new KeyPool('freerouter', ['flaky', 'live']);
    await rejectOnce(pool, 'flaky');
    vi.setSystemTime(31 * 60_000);
    const seen: string[] = [];
    for (let i = 0; i < 2; i++) seen.push(await withKeyRotation(pool, async (key) => key));
    expect(seen).toContain('flaky');
    resetKeyPools();
    const file = JSON.parse(readFileSync(path.join(stateDir, 'key-health.json'), 'utf8')) as Record<string, unknown>;
    expect(file).not.toHaveProperty(keyFingerprint('flaky'));
  });

  it('does not hold back a different value put in the same variable', async () => {
    await rejectOnce(new KeyPool('freerouter', ['old-value', 'live']), 'old-value');
    resetKeyPools();
    const pool = new KeyPool('freerouter', ['new-value', 'live']);
    expect((await pool.acquire()).key).toBe('new-value');
  });

  it('names the variable it came from, in the lease and the pool error', async () => {
    const entries = collectPoolKeyEntries(['FREE_ROUTER_API_KEY'], { FREE_ROUTER_API_KEY: 'a', FREE_ROUTER_API_KEY_1: 'b' });
    expect(entries).toEqual([
      { key: 'a', name: 'FREE_ROUTER_API_KEY' },
      { key: 'b', name: 'FREE_ROUTER_API_KEY_1' },
    ]);
    vi.stubEnv('FREE_ROUTER_API_KEY', 'a');
    vi.stubEnv('FREE_ROUTER_API_KEY_1', 'b');
    const pool = getKeyPool('freerouter');
    const lease = await pool.acquire();
    expect(lease.name).toBe('FREE_ROUTER_API_KEY');
    lease.release();
    await expect(withKeyRotation(pool, async () => Promise.reject(httpError(401)))).rejects.toMatchObject({ status: 401 });
    await expect(pool.acquire()).rejects.toThrow(/FREE_ROUTER_API_KEY_1: 401 invalid api key/);
  });
});
