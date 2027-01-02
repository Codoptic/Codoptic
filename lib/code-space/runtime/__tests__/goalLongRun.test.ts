import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkWords, closeGoalRun, driveToGoal, throughOutages } from '../run/goalDriver';
import { createGoal, loadGoal, neverChecked, updateGoal, type GoalRecord } from '../goalStore';

// Long goals (W1): the goal is looked at while its agent keeps working (point 1), outage waiting is not working time (point 4),
// setting the same goal again keeps its time and checks (point 4), and a goal that never ran a check says so (point 5).

const UNIT = 10;
const saved = process.env.CODOPTIC_STATE_DIR;
let stateDir: string;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'goal-long-run-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});

afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(stateDir, { recursive: true, force: true });
});

/** A request the goal store will keep: the fields a run needs to be started again. */
function requestFor(sessionId: string, root: string) {
  return { sessionId, projectRoot: root, projectName: 'project', messages: [{ role: 'user', content: 'the tests pass' }], providerId: 'openai', mode: 'code' } as never;
}

/** A loop that never returns on its own: it works until its run is stopped. `thread` is what it has done, counted by progressMark. */
function endlessLoop(thread: unknown[], signal: AbortSignal) {
  const counter = { reads: 0 };
  return {
    counter,
    // The agent starts work after the watch has taken its baseline: one edit, so the run has changed.
    run: () => {
      thread.push({ role: 'assistant', toolCalls: [{ name: 'edit_file', input: {} }] });
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve({ completed: false, success: false, summary: 'Run stopped.', stopReason: 'aborted' })));
    },
    // Read once for each look of the watch, so counting the reads counts the units that have gone by.
    exportThread: () => { counter.reads += 1; return thread; },
    startAfresh: () => undefined,
    failingTests: () => '',
    lastReplyAt: 0,
  };
}

describe('the goal while its agent keeps working (point 1)', () => {
  it('runs one check and posts one note when a loop never returns, and no second check while nothing changes', async () => {
    const sessionId = `long-watch-${Date.now()}`;
    const goal = { sessionId, condition: 'the tests pass', runId: 'run-watch', checklist: ['R1: the tests pass'] } as unknown as GoalRecord;
    const controller = new AbortController();
    // A check is due only when the run has changed since the watch began, so the loop's own work is what makes it due.
    const thread: unknown[] = [];
    const watchCheck = vi.fn(async () => ({ ran: true, failed: ['npm run test'], passed: [], notRun: [] }));
    const emit = vi.fn(async (_event: unknown) => undefined);
    const ctx = {
      runId: 'run-watch', ledger: new Map(), emit, emitRuntime: vi.fn(async () => undefined),
      mission: { watchCheck, takeNews: () => '', before: async () => null, round: async () => undefined, check: async () => ({ problem: '', failed: [], shows: [], excused: [], askedForTests: false, askedQuote: null }) },
    };
    const loop = endlessLoop(thread, controller.signal);
    const finished = driveToGoal({ goal, loop: loop as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: vi.fn(async () => ({ met: true, reason: 'x' })) as never, independent: (async () => null) as never, waitUnitMs: UNIT, signal: controller.signal });

    await vi.waitFor(() => expect(watchCheck).toHaveBeenCalledTimes(1), { timeout: 5_000 });
    await vi.waitFor(() => expect(emit.mock.calls.some(([event]) => /npm run test fails/.test(String((event as { status: { title: string } }).status.title)))).toBe(true));
    expect(emit.mock.calls.filter(([event]) => /fails\. The agent keeps working/.test(String((event as { status: { title: string } }).status.title)))).toHaveLength(1);

    // Nothing changed: forty more looks go by, and no second check is made. The stuck note is posted once, at thirty units of no change.
    const reads = loop.counter.reads;
    await vi.waitFor(() => expect(loop.counter.reads).toBeGreaterThan(reads + 40), { timeout: 10_000 });
    expect(watchCheck).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls.filter(([event]) => /Nothing has changed for 30 min/.test(String((event as { status: { title: string } }).status.title)))).toHaveLength(1);
    // The agent works again: the next check comes.
    thread.push({ role: 'assistant', toolCalls: [{ name: 'edit_file', input: {} }] });
    await vi.waitFor(() => expect(watchCheck).toHaveBeenCalledTimes(2), { timeout: 5_000 });

    controller.abort();
    await finished;
  }, 20_000);
});

describe('outage waiting is not working time (point 4)', () => {
  it('stops the goal clock for an outage wait, and counts the outage apart', async () => {
    const sessionId = `long-outage-${Date.now()}`;
    const request = requestFor(sessionId, stateDir);
    await createGoal({ condition: 'the app builds', maxMs: 60 * 60_000, root: stateDir, request });
    await updateGoal(sessionId, (record) => { record.runId = 'run-outage'; record.runStartedAt = Date.now(); });
    const goal = (await loadGoal(sessionId))!;
    const ctx = { runId: 'run-outage', ledger: new Map(), emit: vi.fn(async () => undefined), emitRuntime: vi.fn(async () => undefined) };
    let calls = 0;
    const ok = { completed: true, success: true, summary: 'done', stopReason: 'completed' as const };
    const loop = {
      run: async () => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('the provider is busy'), { status: 503 });
        return ok;
      },
      exportThread: () => [],
      startAfresh: () => undefined,
      failingTests: () => '',
      lastReplyAt: 0,
    };
    await driveToGoal({ goal, loop: loop as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: vi.fn(async () => ({ met: true, reason: 'ok' })) as never, independent: (async () => null) as never, waitUnitMs: UNIT, runningWork: () => ({ jobs: [], helpers: [] }) });
    const after = (await loadGoal(sessionId))!;
    expect(after.outage).toBeUndefined();
    // The wait was one unit (the first outage wait is one minute), and it is kept apart.
    expect(after.outageMs ?? 0).toBeGreaterThan(0);
    expect(after.outageMs ?? 0).toBeLessThan(60 * 60_000);
  });

  it('begins and ends the outage clock around the wait, and only once for one outage', async () => {
    const begin = vi.fn(async () => undefined);
    const end = vi.fn(async () => undefined);
    let calls = 0;
    const result = await throughOutages(
      async () => { calls += 1; if (calls === 1) throw Object.assign(new Error('busy'), { status: 503 }); return 'ok'; },
      async () => 'ok',
      () => 'stopped',
      { runId: 'r', emit: vi.fn(async () => undefined), emitRuntime: vi.fn(async () => undefined) } as never,
      { waitUnitMs: 1, outage: { begin, end } },
    );
    expect(result).toBe('ok');
    expect(begin).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
    expect(begin.mock.invocationCallOrder[0]!).toBeLessThan(end.mock.invocationCallOrder[0]!);
  });

  it('gives up on the same fault of our own code though the model answers before it each time', async () => {
    let calls = 0;
    let answered = 0;
    const broken = async (): Promise<string> => {
      calls += 1;
      answered = Date.now();
      if (calls > 30) return 'never given up';
      throw new Error('Debug Failure. Output generation failed');
    };
    const ctx = { runId: 'r', emit: vi.fn(async () => undefined), emitRuntime: vi.fn(async () => undefined) } as never;
    await expect(throughOutages(broken, broken, () => 'stopped', ctx, { waitUnitMs: 1_000 / 60, lastReplyAt: () => answered })).rejects.toThrow('Output generation failed');
    expect(calls).toBe(4);
  });

  it('still counts a refusal of the provider afresh once the model has answered', async () => {
    let calls = 0;
    let answered = 0;
    const refused = async (): Promise<string> => {
      calls += 1;
      answered = Date.now();
      if (calls > 8) return 'done';
      throw Object.assign(new Error('bad request'), { status: 400 });
    };
    const ctx = { runId: 'r', emit: vi.fn(async () => undefined), emitRuntime: vi.fn(async () => undefined) } as never;
    expect(await throughOutages(refused, refused, () => 'stopped', ctx, { waitUnitMs: 1, lastReplyAt: () => answered })).toBe('done');
  });
});

describe('setting the same goal again (point 4)', () => {
  it('keeps the time and the checks of a goal not yet met, and starts a different goal fresh', async () => {
    const sessionId = `long-again-${Date.now()}`;
    const request = requestFor(sessionId, stateDir);
    await createGoal({ condition: 'the tests pass', maxMs: 4 * 3_600_000, root: stateDir, request });
    await updateGoal(sessionId, (record) => {
      record.usedMs = 14_399_000;
      record.checkCount = 1;
      record.checks = [{ at: 1, met: false, reason: 'two tests fail' }];
      record.status = 'out_of_time';
    });
    await createGoal({ condition: 'the tests pass', maxMs: 4 * 3_600_000, root: stateDir, request });
    const again = (await loadGoal(sessionId))!;
    expect(again.status).toBe('active');
    // A goal set again gets the full allowance; the time worked before is kept as history (W1 review 1).
    expect(again.usedMs).toBe(0);
    expect(again.historyMs).toBe(14_399_000);
    expect(again.checkCount).toBe(1);
    expect(again.checks).toHaveLength(1);

    await createGoal({ condition: 'the docs are written', maxMs: 4 * 3_600_000, root: stateDir, request });
    const fresh = (await loadGoal(sessionId))!;
    expect(fresh.usedMs).toBe(0);
    expect(fresh.checks).toEqual([]);
    expect(fresh.checkCount).toBe(0);
  });
});

describe('a goal that never ran a check says so (point 5)', () => {
  it('says "never checked" in the end note of a goal that ran out of time with no check', async () => {
    const sessionId = `long-never-${Date.now()}`;
    const request = requestFor(sessionId, stateDir);
    await createGoal({ condition: 'the tests pass', maxMs: 60_000, root: stateDir, request });
    await updateGoal(sessionId, (record) => { record.runId = 'run-never'; });
    const timedOut = new AbortController();
    timedOut.abort(Object.assign(new Error('time'), { name: 'TimeoutError' }));
    const emitRuntime = vi.fn(async () => undefined);
    await closeGoalRun(sessionId, 'run-never', timedOut.signal, emitRuntime);
    const goal = (await loadGoal(sessionId))!;
    expect(goal.status).toBe('out_of_time');
    expect(goal.note).toMatch(/Never checked, so nothing is shown to pass/);
    expect(neverChecked(goal)).toBe(true);
    expect(checkWords({ ...goal, checkCount: 2 } as GoalRecord)).not.toMatch(/Never checked/);
  });
});
