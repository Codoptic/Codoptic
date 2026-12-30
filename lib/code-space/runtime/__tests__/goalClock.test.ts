import { mkdtempSync, rmSync } from 'node:fs';
import nodeTimers from 'node:timers';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRuntimeRequestSchema } from '@/lib/code-space/runtime/run/schemas';
import {
  checkpointRunTime,
  createGoal,
  goalView,
  loadGoal,
  startRunClock,
  updateGoal,
  type GoalRecord,
} from '@/lib/code-space/runtime/goalStore';
import { resumeGoals } from '@/lib/code-space/runtime/goalResume';

const MIN = 60_000;
const T0 = Date.parse('2026-12-30T03:12:39.000Z');
const ROOT = '/tmp/codoptic-goal-clock';
let stateDir = '';

function request(sessionId: string) {
  return AgentRuntimeRequestSchema.parse({
    sessionId, projectRoot: ROOT, projectName: 'Demo', messages: [{ role: 'user', content: 'Rebuild the module' }],
    providerId: 'local', model: 'model-a', mode: 'code', apiKey: 'not-a-real-key',
  });
}

/** Mirrors openGoal when a goal starts: the clock starts now. */
async function startClock(sessionId: string): Promise<GoalRecord> {
  return (await updateGoal(sessionId, (goal) => {
    goal.status = 'active';
    goal.note = undefined;
    goal.runId = `run-${sessionId}`;
    goal.runStartedAt = Date.now();
  }))!;
}

/** Real time for the file reads a restart does; fake timers only move the clock the code under test reads. */
const realTime = (ms: number) => new Promise((resolve) => nodeTimers.setTimeout(resolve, ms));

/** Moves the fake clock on in steps, letting each step's file reads finish before the next. */
async function passTime(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 30_000) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 30_000));
    await realTime(50);
  }
}

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), 'goal-clock-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', stateDir);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], now: T0 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(stateDir, { recursive: true, force: true });
});

describe('a rest or outage wait that a server restart interrupts (goal-1)', () => {
  it('keeps the time already counted, including the part of the rest that was served', async () => {
    await createGoal({ condition: 'x', maxMs: 240 * MIN, root: ROOT, request: request('w1') });
    await startClock('w1');
    // 5 min of work, then a 60 min rest begins; the record says when it ends.
    vi.setSystemTime(T0 + 5 * MIN);
    await updateGoal('w1', (g) => { g.status = 'active'; g.wait = { from: Date.now(), until: Date.now() + 60 * MIN }; });
    // The server stops at 65 min (the rest is over) and starts again at 70 min.
    vi.setSystemTime(T0 + 70 * MIN);
    const started: GoalRecord[] = [];
    await resumeGoals(Date.now() + 60_000, async (g) => { started.push(g); });
    await realTime(50);
    const after = await loadGoal('w1');
    expect(after!.usedMs).toBe(65 * MIN);
    expect(started.length).toBe(1);
  });

  it('waits out the rest that was still running after the restart, counting it, then runs again', async () => {
    await createGoal({ condition: 'x', maxMs: 240 * MIN, root: ROOT, request: request('w2') });
    await startClock('w2');
    vi.setSystemTime(T0 + 5 * MIN);
    await updateGoal('w2', (g) => { g.wait = { from: Date.now(), until: Date.now() + 60 * MIN }; });
    // Restart at 30 min into the rest: 5 min of work and 25 min of rest are counted; the run waits for the other 35 min.
    vi.setSystemTime(T0 + 30 * MIN);
    const started: GoalRecord[] = [];
    await resumeGoals(Date.now() + 60_000, async (g) => { started.push(g); });
    await realTime(50);
    expect(started.length).toBe(0);
    expect((await loadGoal('w2'))!.usedMs).toBe(25 * MIN + 5 * MIN);
    await passTime(34 * MIN);
    expect(started.length).toBe(0);
    await passTime(2 * MIN);
    expect(started.length).toBe(1);
    const after = await loadGoal('w2');
    expect(after!.usedMs).toBe(65 * MIN);
    expect(after!.runStartedAt).toBeUndefined();
    expect(after!.wait).toBeUndefined();
  });

  it('a person stopping the goal ends the rest that is waited out after a restart', async () => {
    await createGoal({ condition: 'x', maxMs: 240 * MIN, root: ROOT, request: request('w3') });
    await startClock('w3');
    vi.setSystemTime(T0 + 5 * MIN);
    await updateGoal('w3', (g) => { g.wait = { from: Date.now(), until: Date.now() + 60 * MIN }; });
    vi.setSystemTime(T0 + 30 * MIN);
    const started: GoalRecord[] = [];
    await resumeGoals(Date.now() + 60_000, async (g) => { started.push(g); });
    await passTime(2 * MIN);
    await updateGoal('w3', (g) => { g.status = 'stopped'; g.note = 'You stopped the run.'; });
    await passTime(60 * MIN);
    expect(started.length).toBe(0);
    expect((await loadGoal('w3'))!.runStartedAt).toBeUndefined();
  });
});

describe('a goal that is not working at a restart (goal-2, goal-3)', () => {
  it('closes the clock of a goal left waiting at its last mark, so downtime is not counted', async () => {
    await createGoal({ condition: 'x', maxMs: 240 * MIN, root: ROOT, request: request('g2')});
    await startClock('g2');
    vi.setSystemTime(T0 + 60 * MIN);
    await updateGoal('g2', (g) => { g.status = 'waiting'; g.note = 'The agent asked you a question.'; });
    vi.setSystemTime(T0 + 120 * MIN);
    await resumeGoals(Date.now() + 60_000, async () => undefined);
    const after = await loadGoal('g2');
    expect(after!.usedMs).toBe(60 * MIN);
    expect(after!.runStartedAt).toBeUndefined();
    expect(goalView(after!).usedMs).toBe(60 * MIN);
  });

  it('closes the clock of a met goal whose run was cut off, at the time it was met', async () => {
    await createGoal({ condition: 'x', maxMs: 240 * MIN, root: ROOT, request: request('g3') });
    await startClock('g3');
    vi.setSystemTime(T0 + 60 * MIN);
    await updateGoal('g3', (g) => { g.status = 'met'; });
    vi.setSystemTime(T0 + 186 * MIN);
    await resumeGoals(Date.now() + 60_000, async () => undefined);
    const met = await loadGoal('g3');
    expect(met!.runStartedAt).toBeUndefined();
    expect(met!.usedMs).toBe(60 * MIN);
    expect(goalView(met!).usedMs).toBe(60 * MIN);
  });

  it('starting the clock again closes the open one at its last mark first', async () => {
    await createGoal({ condition: 'x', maxMs: 240 * MIN, root: ROOT, request: request('g4') });
    await startClock('g4');
    vi.setSystemTime(T0 + 60 * MIN);
    const left = (await updateGoal('g4', (g) => { g.status = 'waiting'; }))!;
    vi.setSystemTime(T0 + 120 * MIN);
    await updateGoal('g4', (g) => { startRunClock(g, Date.now()); });
    vi.setSystemTime(T0 + 150 * MIN);
    expect(goalView((await loadGoal('g4'))!).usedMs).toBe(90 * MIN);
    expect(left.usedMs).toBe(0);
  });

  it('the page never shows more than the time allowed', () => {
    const goal = {
      version: 1, kind: 'goal', sessionId: 's', projectRoot: ROOT, condition: 'x', status: 'active', createdAt: 0, updatedAt: 0,
      maxMs: 60 * MIN, usedMs: 0, runStartedAt: T0 - 120 * MIN, checks: [], checkCount: 0, restartsWithoutProgress: 0, request: request('s'),
    } as unknown as GoalRecord;
    expect(goalView(goal).usedMs).toBe(60 * MIN);
  });
});

describe('the stored time used during a run (goal-4)', () => {
  it('a checkpoint writes the time worked so far, without counting it twice', async () => {
    await createGoal({ condition: 'x', maxMs: 240 * MIN, root: ROOT, request: request('c1') });
    await startClock('c1');
    vi.setSystemTime(T0 + 50 * MIN);
    await updateGoal('c1', (g) => { checkpointRunTime(g); });
    const stored = await loadGoal('c1');
    expect(stored!.usedMs).toBe(50 * MIN);
    expect(goalView(stored!).usedMs).toBe(50 * MIN);
    vi.setSystemTime(T0 + 70 * MIN);
    expect(goalView((await loadGoal('c1'))!).usedMs).toBe(70 * MIN);
  });
});
