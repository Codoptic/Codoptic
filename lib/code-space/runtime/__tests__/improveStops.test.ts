import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import { loadState } from '@/lib/improve/state';
import { createImproveGoal, loadGoal, type GoalRecord, type ImproveSettings } from '../goalStore';
import { driveImprove, improveId, superviseImprove, type RunTry } from '../run/improveDriver';
import { makeImproveProject } from './improveProject';

// V2_H point A: a round in which the agent never worked is not a round. Each case goes through the real loop and driver.

const saved = process.env.CODOPTIC_STATE_DIR;
let base: string;
let project: string;
const SESSION = 'improve-stops';
const folderBase = () => path.join(base, 'folders');

const SETTINGS: ImproveSettings = {
  command: 'node scripts/bench.mjs',
  rule: { kind: 'line', pattern: 'time: (\\d+) ms' },
  direction: 'lower',
  checksCommand: 'npm run check',
  runsPerMeasure: 3,
  maxRuns: 3,
  maxRounds: 3,
  noGainRounds: 8,
  measureTimeoutMs: 20_000,
  maxHours: 1,
};

// The text Code mode gives as its whole reply when the provider has no key (codeMode.ts), as the real run hands it over.
const NO_KEY = 'The "freerouter" provider is not configured (no API key found), so Code mode cannot run autonomously. Add a provider key and retry.';

beforeEach(async () => {
  base = await mkdtemp(path.join(process.cwd(), '.tmp-improve-stops-'));
  process.env.CODOPTIC_STATE_DIR = path.join(base, 'state');
  project = await makeImproveProject(base);
});

afterEach(async () => {
  setLiveTurnForTests(null);
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(base, { recursive: true, force: true });
});

function standIn(values: Record<number, number>): RunTry {
  return async ({ sessionId, folder }) => {
    const round = Number(/-try-(\d+)$/.exec(sessionId)?.[1]);
    await writeFile(path.join(folder, 'src', 'speed.ts'), `export const DELAY = ${values[round] ?? 200};\n`);
    return null;
  };
}

/** A run that changes no file and says so. */
const changesNothing: RunTry = async () => null;

async function newGoal(): Promise<GoalRecord> {
  return createImproveGoal({ settings: SETTINGS, root: project, sessionId: SESSION, request: { sessionId: SESSION, projectRoot: project, projectName: 'demo', messages: [{ role: 'user', content: 'x' }], mode: 'code' } as never, maxMs: 3_600_000 });
}

describe('V2_H point A: a round in which the agent never worked is not a round', () => {
  it('A1: a run that cannot start for a reason only the person can fix stops at once as needs you, and starting again goes on', async () => {
    const goal = await newGoal();
    let calls = 0;
    const noKey: RunTry = async () => {
      calls += 1;
      return NO_KEY;
    };
    const stopped = await driveImprove({ goal, runTry: noKey, session: null, folderBase: folderBase() });
    expect(stopped.status).toBe('needs_you');
    expect(stopped.rounds).toHaveLength(0);
    expect(stopped.note).toMatch(/API key/);
    expect(calls).toBe(1);
    expect((await loadGoal(SESSION))?.status).toBe('waiting');
    expect((await loadState(improveId(goal)))?.status).toBe('needs_you');

    // Starting again goes on from where it was: the key is there now, so round 1 runs and is kept.
    const resumed = await driveImprove({ goal, runTry: standIn({ 1: 100 }), session: null, folderBase: folderBase() });
    expect(resumed.rounds[0]).toMatchObject({ n: 1, status: 'kept' });
    expect(resumed.status).toBe('out_of_rounds');
  }, 120_000);

  it('A2: an outage waits as a goal does, with the goal words and no round counted', async () => {
    const goal = await newGoal();
    let attempts = 0;
    const flaky: RunTry = async (input) => {
      attempts += 1;
      if (attempts <= 2) return 'The model could not be reached.';
      return standIn({ 1: 100 })(input);
    };
    const waits: number[] = [];
    const notes: string[] = [];
    const state = await superviseImprove({
      goal,
      runTry: flaky,
      session: null,
      folderBase: folderBase(),
      waitUnitMs: 1,
      onWait: (minutes) => {
        waits.push(minutes);
        void loadGoal(SESSION).then((g) => notes.push(g?.note ?? ''));
      },
    });
    expect(waits).toEqual([1, 2]);
    expect(notes[0]).toBe('The model provider cannot answer (The model could not be reached.). Trying again in 1 min.');
    expect(state.rounds[0]).toMatchObject({ n: 1, status: 'kept' });
    expect(state.rounds).toHaveLength(3);
  }, 120_000);

  it('A3: a run that changed no file is one round "No change was made", not measured, and the stop rule still applies', async () => {
    const goal = await newGoal();
    const state = await driveImprove({ goal, runTry: changesNothing, session: null, folderBase: folderBase() });
    expect(state.rounds).toHaveLength(3);
    for (const round of state.rounds) {
      expect(round.status).toBe('no_change');
      expect(round.reason).toBe('No change was made. Not measured: the number cannot have moved.');
      expect(round.bestRuns).toBeUndefined();
      expect(round.trialRuns).toBeUndefined();
    }
    expect(state.status).toBe('out_of_rounds');
  }, 120_000);
});
