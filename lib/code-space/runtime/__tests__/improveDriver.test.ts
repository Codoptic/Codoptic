import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import { loadState, saveState, stateFile, type LoopState } from '@/lib/improve/state';
import { processAlive } from '../fileLock';
import { createGoal, createImproveGoal, loadGoal, type GoalRecord, type ImproveSettings } from '../goalStore';
import { improveId, driveImprove, stopImprove, type RunTry } from '../run/improveDriver';
import { POST } from '@/app/api/code-space/goals/[sessionId]/route';
import { git, makeImproveProject } from './improveProject';

// V2 piece 1, points 2-4: Stop, a note, an outage, and restarts in the middle of a try and of a measure, through the real driver.
// The agent here is a stand-in that writes the constant into the try's folder (the whole-run test uses the real run code).

const saved = process.env.CODOPTIC_STATE_DIR;
let base: string;
let project: string;
const SESSION = 'improve-driver';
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

beforeEach(async () => {
  base = await mkdtemp(path.join(process.cwd(), '.tmp-improve-drv-'));
  process.env.CODOPTIC_STATE_DIR = path.join(base, 'state');
  project = await makeImproveProject(base);
});

afterEach(async () => {
  setLiveTurnForTests(null);
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(base, { recursive: true, force: true });
});

/** A stand-in agent: round N writes DELAY = values[N] into the try's folder and returns its text. */
function standIn(values: Record<number, number>, prompts: string[] = []): RunTry {
  return async ({ sessionId, folder, prompt }) => {
    prompts.push(prompt);
    const round = Number(/-try-(\d+)$/.exec(sessionId)?.[1]);
    await writeFile(path.join(folder, 'src', 'speed.ts'), `export const DELAY = ${values[round] ?? 200};\n`);
    return null;
  };
}

async function newGoal(): Promise<GoalRecord> {
  return createImproveGoal({ settings: SETTINGS, root: project, sessionId: SESSION, request: { sessionId: SESSION, projectRoot: project, projectName: 'demo', messages: [{ role: 'user', content: 'x' }], mode: 'code' } as never, maxMs: 3_600_000 });
}

/** A stand-in agent that works until Stop. If Stop came first, it returns at once. */
function blockUntilStopped(signal: AbortSignal): Promise<string | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true }));
}

async function waitFor(check: () => Promise<boolean>, what: string, seen: () => Promise<unknown> = async () => null): Promise<void> {
  const until = Date.now() + 30_000;
  while (!(await check())) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}; last seen: ${JSON.stringify(await seen())}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const stateOf = (goal: GoalRecord) => loadState(improveId(goal));

describe('the improve goal record (V2 piece 1, point 1)', () => {
  it('keeps the improve settings on the goal, and an older goal record loads with no kind', async () => {
    const goal = await newGoal();
    const loaded = await loadGoal(SESSION);
    expect(loaded?.goalKind).toBe('improve');
    expect(loaded?.improve?.command).toBe('node scripts/bench.mjs');
    expect(loaded?.improve?.direction).toBe('lower');
    expect(goal.sessionId).toBe(SESSION);

    await createGoal({ condition: 'the tests pass', maxMs: 3_600_000, root: project, request: { sessionId: 'plain', projectRoot: project, projectName: 'demo', messages: [{ role: 'user', content: 'the tests pass' }], mode: 'code' } as never });
    const plain = await loadGoal('plain');
    expect(plain?.goalKind).toBeUndefined();
    expect(plain?.improve).toBeUndefined();
  });
});

describe('Stop, a note, an outage and restarts through the driver (V2 piece 1, point 3)', () => {
  it('Stop during a try stops the loop, keeps the best, and records the stop on the goal', async () => {
    const goal = await newGoal();
    const run = driveImprove({ goal, runTry: ({ signal }) => blockUntilStopped(signal), session: null, folderBase: folderBase() });
    await waitFor(async () => Boolean((await stateOf(goal))?.running), 'a try in progress', async () => ({ status: (await stateOf(goal))?.status, early: await Promise.race([run.then(() => 'ended', (e: Error) => `rejected: ${e.message}`), new Promise((r) => setTimeout(() => r('still running'), 50))]) }));
    expect(stopImprove(SESSION)).toBe(true);
    const state = await run;
    expect(state.status).toBe('stopped');
    expect(state.best?.median).toBe(200);
    expect((await loadGoal(SESSION))?.status).toBe('stopped');
    expect(stopImprove(SESSION)).toBe(false);
  }, 60_000);

  it('an outage pauses the loop and the goal says it waits; starting again resumes at the same round', async () => {
    const goal = await newGoal();
    const down: RunTry = async () => 'The model could not be reached.';
    const paused = await driveImprove({ goal, runTry: down, session: null, folderBase: folderBase() });
    expect(paused.status).toBe('paused');
    expect(paused.rounds).toHaveLength(0);
    expect((await loadGoal(SESSION))?.status).toBe('waiting');

    const resumed = await driveImprove({ goal, runTry: standIn({ 1: 100 }), session: null, folderBase: folderBase() });
    expect(resumed.rounds[0]).toMatchObject({ n: 1, status: 'kept' });
    expect(resumed.status).toBe('out_of_rounds');
    expect(git(project, ['status', '--porcelain'])).toBe('');
  }, 120_000);

  it('a note from the person reaches the next round, and is then cleared', async () => {
    await newGoal();
    const response = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ note: 'Try the cache in the loader first.' }) }), { params: Promise.resolve({ sessionId: SESSION }) });
    expect(response.status).toBe(200);
    const prompts: string[] = [];
    await driveImprove({ goal: (await loadGoal(SESSION))!, runTry: standIn({ 1: 100 }, prompts), session: null, folderBase: folderBase() });
    expect(prompts[0]).toContain('Try the cache in the loader first.');
    expect((await loadGoal(SESSION))?.improveNotes).toEqual([]);
  }, 120_000);

  it('a restart in the middle of a try marks that try lost, removes its folder, and finishes the loop', async () => {
    const goal = await newGoal();
    const run = driveImprove({ goal, runTry: ({ signal }) => blockUntilStopped(signal), session: null, folderBase: folderBase() });
    await waitFor(async () => Boolean((await stateOf(goal))?.running), 'a try in progress');
    const tryFolder = (await stateOf(goal))!.running!.dir;
    stopImprove(SESSION);
    await run;
    // What a crash leaves: the loop still marked as running, by a process that is gone.
    const exited = spawn(process.execPath, ['-e', '0']);
    await new Promise((resolve) => exited.on('exit', resolve));
    const crashed = (await stateOf(goal))!;
    await saveState({ ...crashed, status: 'running', owner: { pid: exited.pid!, at: Date.now() } } as LoopState);

    const finished = await driveImprove({ goal, runTry: standIn({ 2: 100 }), session: null, folderBase: folderBase() });
    expect(finished.rounds.find((round) => round.status === 'lost')).toMatchObject({ n: 1 });
    expect(finished.rounds.find((round) => round.n === 2)).toMatchObject({ status: 'kept' });
    expect(finished.status).toBe('out_of_rounds');
    await expect(stat(path.join(folderBase(), 'tries', tryFolder))).rejects.toThrow();
  }, 120_000);

  it('a restart in the middle of a measure stops the measure it recorded, by its id, and no other process', async () => {
    const goal = await createImproveGoal({ settings: { ...SETTINGS, maxRounds: 1 }, root: project, sessionId: SESSION, request: { sessionId: SESSION, projectRoot: project, projectName: 'demo', messages: [{ role: 'user', content: 'x' }], mode: 'code' } as never, maxMs: 3_600_000 });
    await driveImprove({ goal, runTry: standIn({ 1: 200 }), session: null, folderBase: folderBase() });
    const before = (await stateOf(goal))!;
    // The measure that was running when the server stopped: a process the loop started, recorded by its id. And one the loop did not start.
    const recorded = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    try {
      await saveState({
        ...before,
        status: 'running', owner: { pid: 2_147_483_600, at: Date.now() }, settings: { ...before.settings, maxRounds: 3 },
        running: { round: 2, dir: 'gone', idea: 'a slow idea', startedAt: Date.now(), measurePid: recorded.pid },
      } as LoopState);
      expect(processAlive(recorded.pid!)).toBe(true);

      const finished = await driveImprove({ goal, runTry: standIn({ 3: 100 }), session: null, folderBase: folderBase() });
      expect(finished.rounds.find((round) => round.n === 2)).toMatchObject({ status: 'lost' });
      expect(finished.rounds.at(-1)).toMatchObject({ n: 3, status: 'kept' });
      await waitFor(async () => !processAlive(recorded.pid!), 'the recorded measure to stop');
      expect(processAlive(bystander.pid!)).toBe(true);
    } finally {
      try { process.kill(-bystander.pid!, 'SIGKILL'); } catch { /* already gone */ }
      try { process.kill(-recorded.pid!, 'SIGKILL'); } catch { /* already gone */ }
    }
  }, 120_000);

  it('the start route takes the measure in its body, starts the loop, and refuses a bad body', async () => {
    // No model and no key: the run cannot start, and nothing leaves this machine.
    setLiveTurnForTests(async function* () {
      throw new Error('no model in this test');
    });
    const bad = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ projectRoot: project }) }), { params: Promise.resolve({ sessionId: 'route-bad' }) });
    expect(bad.status).toBe(400);

    const body = { projectRoot: project, projectName: 'demo', improve: SETTINGS, model: 'test', providerId: 'openai', apiKey: '' };
    const started = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ sessionId: 'route-ok' }) });
    expect(started.status).toBe(202);
    const json = (await started.json()) as { goal: { condition: string } };
    expect(json.goal.condition).toContain('node scripts/bench.mjs');
    // No key is set, so the run cannot start for a reason only the person can fix: the loop stops at once as needs you (V2_H point A).
    await waitFor(async () => (await loadGoal('route-ok'))?.status === 'waiting', 'the route goal to need you', async () => ({ goal: (await loadGoal('route-ok'))?.status, loop: (await loadState(improveId((await loadGoal('route-ok'))!)))?.status }));
    expect((await loadState(improveId((await loadGoal('route-ok'))!)))?.status).toBe('needs_you');
  }, 120_000);
});

describe('the round prompt (V2 piece 1, point 2)', () => {
  it('tells the agent the best number, the last rounds and what was ruled out', async () => {
    const goal = await newGoal();
    const prompts: string[] = [];
    // Round 1 is discarded (no gain), so round 2 has a ruled-out idea to be told about.
    await driveImprove({ goal, runTry: standIn({ 1: 200, 2: 100 }, prompts), session: null, folderBase: folderBase() });
    expect(prompts[1]).toContain('The best number so far is 200.');
    expect(prompts[1]).toContain('Ideas already tried and ruled out');
    expect(prompts[1]).toMatch(/Last rounds:\n- /);
    expect(await readFile(stateFile(improveId(goal)), 'utf8')).toContain('"status": "out_of_rounds"');
  }, 120_000);
});
