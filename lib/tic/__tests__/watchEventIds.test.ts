/**
 * A watch's event ids: each real change is its own event, even when the price goes back to a value it had before; a retry of
 * the same report keeps its id, so it is delivered once. Fakes only; no page, mail or Mac is touched.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { onTicEvent, type TicEvent } from '../events';
import { createWatch, runWatches, type WatchDeps } from '../watches';
import { firstTic } from '../store';

const START = Date.parse('2026-06-10T08:00:00+10:00');
const STEP = 20 * 60_000;
let dir: string;
let savedDir: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-watch-ids-'));
  savedDir = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(async () => {
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
  await rm(dir, { recursive: true, force: true });
});

function fakes() {
  const state = { now: START, price: 'Bread $4.00', failWake: false, wakes: 0 };
  const deps: WatchDeps = {
    now: () => state.now,
    mail: async () => [],
    fetchPage: async () => ({ title: 'Prices', text: state.price }),
    wake: async () => {
      if (state.failWake) throw new Error('Tic is busy.');
      state.wakes += 1;
    },
    quiet: async () => false,
    paused: async () => false,
  };
  return { state, deps };
}

describe('watch event ids', () => {
  it('gives each real change its own id, even when the price returns to an earlier value', async () => {
    const tic = (await firstTic()).id;
    const { state, deps } = fakes();
    const ids: string[] = [];
    const off = onTicEvent((event: TicEvent) => { ids.push(event.id); });
    await createWatch(tic, { title: 'Bread', source: { kind: 'number', url: 'https://example.com/bread', label: 'Bread' } }, START);
    await runWatches(tic, deps); // the first check primes the watch
    for (const price of ['Bread $4.50', 'Bread $4.00', 'Bread $4.50']) {
      state.now += STEP;
      state.price = price;
      await runWatches(tic, deps);
    }
    off();
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it('a retried report keeps its id, so it is delivered once', async () => {
    const tic = (await firstTic()).id;
    const { state, deps } = fakes();
    const ids: string[] = [];
    const off = onTicEvent((event: TicEvent) => { ids.push(event.id); });
    await createWatch(tic, { title: 'Bread', source: { kind: 'number', url: 'https://example.com/bread', label: 'Bread' } }, START);
    await runWatches(tic, deps);
    state.now += STEP;
    state.price = 'Bread $5.00';
    state.failWake = true;
    await runWatches(tic, deps); // the wake fails: the report is held
    expect(ids).toHaveLength(0);
    state.failWake = false;
    state.now += STEP;
    await runWatches(tic, deps); // the held report is retried
    off();
    expect(ids).toHaveLength(1);
  });
});
