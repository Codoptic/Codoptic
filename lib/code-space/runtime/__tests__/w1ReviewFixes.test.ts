import { mkdir, mkdtemp, rm, writeFile, lstat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGoal, goalView, loadGoal, updateGoal, type GoalRecord } from '../goalStore';
import { goalTimeSignal } from '../goalTimeLimit';
import { copiesFolder, copiesInUse, removeStaleCopies } from '../mission/checkCopy';
import { Mission } from '../mission/mission';
import { startMidRunWatch, type LookAtRun } from '../run/midRunWatch';
import { commandEnded, commandRunning, commandStarted } from '../run/commandBusy';
import { checkNote, nextStuck, offerAgentNote, takeAgentNotes } from '../run/runNotes';

// W1 review fixes. Each test fails on the code as it was before the fix.

const MIN = 60_000;
const saved = process.env.CODOPTIC_STATE_DIR;
let root: string;
let stateDir: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'w1-review-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'w1-review-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'app', scripts: { test: 'node test.js' } }));
  await writeFile(path.join(root, 'test.js'), 'process.exit(0)\n');
});

afterEach(async () => {
  vi.useRealTimers();
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function requestFor(sessionId: string) {
  return { sessionId, projectRoot: root, projectName: 'app', messages: [{ role: 'user', content: 'the tests pass' }], providerId: 'openai', mode: 'code' } as never;
}

describe('fix 1: a goal set again gets the full new allowance', () => {
  it.each(['out_of_time', 'stopped', 'failed'] as const)('a %s goal starts again with its time, and keeps its checks and history', async (status) => {
    const sessionId = `again-${status}-${Date.now()}`;
    const request = requestFor(sessionId);
    await createGoal({ condition: 'the tests pass', maxMs: 4 * 60 * MIN, root, request });
    await updateGoal(sessionId, (record) => { record.status = status; record.usedMs = 4 * 60 * MIN; record.checkCount = 3; record.checklist = ['R1: the tests pass']; });
    const again = await createGoal({ condition: 'the tests pass', maxMs: 2 * 60 * MIN, root, request });
    expect(again.status).toBe('active');
    expect(again.usedMs).toBe(0);
    expect(again.maxMs).toBe(2 * 60 * MIN);
    const stored = (await loadGoal(sessionId))!;
    expect(stored.usedMs).toBe(0);
    expect(stored.historyMs).toBe(4 * 60 * MIN);
    expect(stored.checkCount).toBe(3);
    expect(stored.checklist).toEqual(['R1: the tests pass']);
    expect(goalView(stored).workedBeforeMs).toBe(4 * 60 * MIN);
  });
});

describe('fix 2: the run limit follows the goal record across an outage', () => {
  it('a 1 h goal with 40 min of outage ends at 100 min, not at 60', async () => {
    vi.useFakeTimers();
    let clock = 0;
    const now = () => clock;
    // Worked minutes: to 20 min, then an outage from 20 to 60 that the goal does not count, then work again.
    const worked = (t: number) => (t <= 20 ? t : t <= 60 ? 20 : t - 40);
    const read = async () => ({ kind: 'goal', status: 'active', maxMs: 60 * MIN, usedMs: worked(clock / MIN) * MIN, runStartedAt: null }) as unknown as GoalRecord;
    const limit = goalTimeSignal('outage-run', 60 * MIN, read, now);
    let endedAt: number | undefined;
    limit.signal.addEventListener('abort', () => { endedAt = clock; });
    for (let minute = 1; minute <= 110 && endedAt === undefined; minute += 1) {
      clock = minute * MIN;
      await vi.advanceTimersByTimeAsync(MIN);
      if (minute === 70) expect(limit.signal.aborted).toBe(false);
    }
    expect(endedAt).toBe(100 * MIN);
    limit.cancel();
  });
});

describe('fix 3: what the agent hears between turns', () => {
  it('a note is given once per change, and names what passes when all is well', () => {
    const runId = `notes-${Date.now()}`;
    const text = checkNote({ failed: [], passed: ['npm run test'], unchecked: [], openRequirements: 0 });
    expect(text).toContain('you can finish now');
    expect(offerAgentNote(runId, text!)).toBe(true);
    expect(offerAgentNote(runId, text!)).toBe(false);
    expect(takeAgentNotes(runId)).toEqual([text]);
    expect(takeAgentNotes(runId)).toEqual([]);
  });

  it('says nothing when there is nothing new', () => {
    expect(checkNote({ failed: [], passed: [], unchecked: [], openRequirements: 2 })).toBeNull();
  });
});

describe('fix 4: stuck means the same checks fail twice in a row with nothing new shown', () => {
  it('is said once, and only for the same failing check', () => {
    const first = nextStuck(undefined, ['npm run test'], 1);
    expect(first.stuck).toBe(false);
    const second = nextStuck(first.state, ['npm run test'], 1);
    expect(second.stuck).toBe(true);
    const third = nextStuck(second.state, ['npm run test'], 1);
    expect(third.stuck).toBe(false);
  });

  it('a new requirement shown in between is not stuck', () => {
    const first = nextStuck(undefined, ['npm run test'], 1);
    expect(nextStuck(first.state, ['npm run test'], 2).stuck).toBe(false);
  });
});

describe('fix 5: a copy result is kept apart, and a failure the copy caused is not counted', () => {
  it('a failure naming a left-out file is reported as not checked beside the work, not as a failure', async () => {
    const sessionId = `copy-unchecked-${Date.now()}`;
    const runId = 'run-copy-unchecked';
    const request = requestFor(sessionId);
    await createGoal({ condition: 'the tests pass', maxMs: 3_600_000, root, request });
    await updateGoal(sessionId, (record) => { record.runId = runId; record.checklist = ['R1: the tests pass']; });
    const goal = (await loadGoal(sessionId))!;
    const runner = {
      detectValidationCommands: async () => [{ kind: 'test', command: 'npm', args: ['run', 'test'], cwd: root }],
      runValidationCommands: async () => [{ kind: 'test', command: 'npm run test', status: 'failed', output: "Error: ENOENT: no such file or directory, open '.env'", durationMs: 1 }],
    };
    const ctx = { root, runId, ledger: new Map(), emit: async () => undefined, emitRuntime: async () => undefined };
    const mission = await Mission.open(ctx as never, goal, { session: {} as never, prompt: 'the tests pass', runner: runner as never });
    const found = await mission.watchCheck();
    expect(found.unchecked).toEqual(['npm run test']);
    expect(found.failed).toEqual([]);
    const after = (await loadGoal(sessionId))!;
    expect(after.mission?.checks[0]?.inCopy).toMatchObject({ result: 'not run', unchecked: true });
    expect(after.mission?.checks[0]?.last).toBeUndefined();
  });
});

describe('fix 6: copies left by a crash are removed when a run starts', () => {
  it('removes an old copy, keeps a recent one and one in use', async () => {
    const folder = copiesFolder(root);
    await mkdir(path.join(folder, 'beside-old-1000'), { recursive: true });
    const recent = path.join(folder, `beside-new-${Date.now()}`);
    await mkdir(recent, { recursive: true });
    const busy = path.join(folder, 'beside-busy-1000');
    await mkdir(busy, { recursive: true });
    copiesInUse.add(busy);
    expect(await removeStaleCopies(root)).toBe(1);
    await expect(lstat(path.join(folder, 'beside-old-1000'))).rejects.toThrow();
    await expect(lstat(recent)).resolves.toBeTruthy();
    await lstat(busy);
    copiesInUse.delete(busy);
  });
});

describe('fix 5 (care): a check waits while the agent runs its own command', () => {
  beforeEach(() => vi.useFakeTimers());

  it('does not start a check during a command, and starts it once the command ends', async () => {
    const runId = `busy-${Date.now()}`;
    let look: LookAtRun = { mark: 'a', shape: 0 };
    const check = vi.fn(async () => undefined);
    commandStarted(runId);
    const watch = startMidRunWatch({ unit: MIN, start: { mark: 'a', shape: 0 }, look: async () => look, check, busy: () => commandRunning(runId) });
    look = { mark: 'b', shape: 0 };
    await vi.advanceTimersByTimeAsync(40 * MIN);
    expect(check).toHaveBeenCalledTimes(0);
    commandEnded(runId);
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(check).toHaveBeenCalledTimes(1);
    await watch.stop();
  });

  it('counts two commands of one run, so one ending does not free the run', () => {
    const runId = `count-${Date.now()}`;
    commandStarted(runId);
    commandStarted(runId);
    commandEnded(runId);
    expect(commandRunning(runId)).toBe(true);
    commandEnded(runId);
    expect(commandRunning(runId)).toBe(false);
  });
});
