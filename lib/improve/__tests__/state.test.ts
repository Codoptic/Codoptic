// @vitest-environment node
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadState, ownedElsewhere, recoverAfterRestart, saveState, stateFile, StateCorrupt, type LoopSettings, type LoopState } from '../state';

let dir: string;
const previous = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'improve-state-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});

afterEach(async () => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await fs.rm(dir, { recursive: true, force: true });
});

const settings = (id = 'bench-1'): LoopSettings => ({
  id,
  projectRoot: '/project',
  command: 'npm run bench',
  rule: { kind: 'line', pattern: 'time: (\\d+) ms' },
  direction: 'lower',
  runsPerMeasure: 5,
  maxRuns: 10,
  noGainRounds: 8,
  timeLimitMs: 3_600_000,
  measureTimeoutMs: 600_000,
});

const fresh = (id = 'bench-1'): LoopState => ({
  version: 1,
  settings: settings(id),
  status: 'ready',
  note: '',
  start: null,
  best: null,
  frozen: null,
  rounds: [],
  ruledOut: [],
  running: null,
  usedMs: 0,
  owner: null,
  createdAt: 1,
  updatedAt: 1,
});

describe('saveState and loadState', () => {
  it('round-trips the state and writes it at mode 0600', async () => {
    const state = fresh();
    state.rounds.push({ n: 1, idea: 'cache the parse', status: 'kept', reason: 'Better', files: ['src/a.ts'], at: 5 });
    await saveState(state, 10);
    const back = await loadState('bench-1');
    expect(back?.rounds).toEqual(state.rounds);
    expect(back?.updatedAt).toBe(10);
    expect((await fs.stat(stateFile('bench-1'))).mode & 0o777).toBe(0o600);
  });

  it('returns null when there is no saved loop yet', async () => {
    expect(await loadState('none-yet')).toBeNull();
  });

  it('a damaged file is an error, never an empty loop', async () => {
    await fs.mkdir(path.dirname(stateFile('bench-1')), { recursive: true });
    await fs.writeFile(stateFile('bench-1'), '{"version": 1, "settings"');
    await expect(loadState('bench-1')).rejects.toBeInstanceOf(StateCorrupt);
  });

  it('a full disk (simulated by a file where the folder must be) throws and leaves no temporary file', async () => {
    // The state folder is a file, so no write can land there: the same failure a full disk gives.
    await fs.writeFile(path.join(dir, 'improve'), 'blocked');
    await expect(saveState(fresh())).rejects.toThrow();
    const entries = await fs.readdir(dir);
    expect(entries.filter((e) => e.endsWith('.tmp'))).toEqual([]);
  });

  it('the id is checked before it becomes a file name', () => {
    expect(() => stateFile('../escape')).toThrow();
  });
});

describe('ownership and restart', () => {
  it('a live owner from another process blocks a second window; a dead one does not', () => {
    const state = fresh();
    state.owner = { pid: process.ppid, at: 1 };
    expect(ownedElsewhere(state, process.pid)).toBe(true);
    state.owner = { pid: 999_999_999, at: 1 };
    expect(ownedElsewhere(state, process.pid)).toBe(false);
  });

  it('a try that was running becomes lost, its folder is returned for removal, and the loop is ready to resume', () => {
    const state = fresh();
    state.status = 'running';
    state.running = { round: 4, dir: '/tmp/try-4', idea: 'inline the table', measurePid: 123, startedAt: 2 };
    state.owner = { pid: 1, at: 2 };
    const { state: next, lostDir } = recoverAfterRestart(state, 9);
    expect(lostDir).toBe('/tmp/try-4');
    expect(next.running).toBeNull();
    expect(next.owner).toBeNull();
    expect(next.status).toBe('ready');
    expect(next.rounds).toEqual([expect.objectContaining({ n: 4, status: 'lost', at: 9 })]);
    // The input is not changed.
    expect(state.rounds).toEqual([]);
  });
});

describe('random mixes of saves, crashes and reloads', () => {
  // Seeded, so a failure can be replayed. Each trial: rounds are added and saved; some saves crash part-way (a stray temporary
  // file is left behind, and the save throws); then the state is read back. Every reload must show exactly the last save that
  // finished, with each round once, never a partial or an earlier one.
  const mulberry = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('300 seeded trials: every reload shows the last finished save, each round exactly once', async () => {
    let failures = 0;
    for (let trial = 0; trial < 300; trial += 1) {
      const rand = mulberry(1000 + trial);
      const id = `mix-${trial}`;
      const state = fresh(id);
      let lastSaved: LoopState['rounds'] = [];
      for (let step = 0; step < 12; step += 1) {
        state.rounds.push({ n: state.rounds.length + 1, idea: `idea ${step}`, status: 'discarded', reason: 'no gain', files: [], at: step });
        if (rand() < 0.25) {
          // A crash part-way: a stray temporary file, and the save throws. The finished file must still be the last good one.
          const target = stateFile(id);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(`${target}.crash.tmp`, '{"partial');
          continue;
        }
        await saveState(state, step);
        lastSaved = JSON.parse(JSON.stringify(state.rounds));
        if (rand() < 0.3) {
          const back = await loadState(id);
          if (JSON.stringify(back?.rounds) !== JSON.stringify(lastSaved)) failures += 1;
        }
      }
      const back = await loadState(id);
      if (JSON.stringify(back?.rounds) !== JSON.stringify(lastSaved)) failures += 1;
    }
    expect(failures).toBe(0);
  }, 120_000); // every save is fsynced: 300 trials of ~12 saves each are slow on a busy Mac, not wrong
});
