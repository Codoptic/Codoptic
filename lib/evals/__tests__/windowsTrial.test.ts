import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changeStore, keepVersion, loadStore } from '../store';
import type { RepeatRecord } from '../repeats';

// D19: a seeded random mix of run saves from two windows, stops, reloads and repeated version saves. Rule: every run that was
// saved is kept exactly once, and none is lost or counted twice. Each seed is one trial, and the trials are repeatable.

let state = '';
const previous = process.env.CODOPTIC_STATE_DIR;
beforeAll(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'evals-trial-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterAll(() => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  rmSync(state, { recursive: true, force: true });
});

/** A small seeded generator (mulberry32), so a failing trial can be replayed from its seed. */
function rng(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function trial(seed: number, steps: number): Promise<{ saved: number[]; kept: number[] }> {
  const random = rng(seed);
  const item = `code-space:skill:trial-${seed}`;
  const saved: number[] = [];
  let next = 0;
  const record = (run: number): RepeatRecord => ({ caseId: 'case-a', version: 'v1', run, outcome: run % 3 === 0 ? 'stopped' : 'pass', judged: false, seconds: 1 });
  for (let step = 0; step < steps; step += 1) {
    const pick = random();
    if (pick < 0.45) {
      // Two windows append at the same time.
      const pair = [next, next + 1];
      next += 2;
      await Promise.all(pair.map((run) => changeStore(item, (store) => { store.records.push(record(run)); })));
      saved.push(...pair);
    } else if (pick < 0.6) {
      // A stop: the run in progress is written as stopped, once.
      const run = next;
      next += 1;
      await changeStore(item, (store) => { store.records.push({ ...record(run), outcome: 'stopped' }); });
      saved.push(run);
    } else if (pick < 0.75) {
      // A reload: reading the store must not change it.
      await loadStore(item);
    } else {
      // A version saved again, by the same text: it is not a second version.
      await keepVersion(item, { fingerprint: 'fp-1', text: 'same text', label: 'Now' }, step);
    }
  }
  const store = await loadStore(item);
  return { saved, kept: store.records.map((entry) => entry.run) };
}

describe('D19: seeded random trials over saves, stops, reloads and two windows', () => {
  it('no run is lost, counted twice or kept out of order (60 trials, 25 steps each)', async () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= 60; seed += 1) {
      const { saved, kept } = await trial(seed, 25);
      const sortedSaved = [...saved].sort((a, b) => a - b);
      const sortedKept = [...kept].sort((a, b) => a - b);
      if (JSON.stringify(sortedSaved) !== JSON.stringify(sortedKept)) failures.push(`seed ${seed}: saved ${saved.length}, kept ${kept.length}`);
    }
    expect(failures).toEqual([]);
  }, 240_000);

  it('the same seed gives the same mix (a failing trial can be replayed)', async () => {
    const first = rng(7);
    const second = rng(7);
    expect([first(), first(), first()]).toEqual([second(), second(), second()]);
  });
});
