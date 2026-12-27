import { describe, expect, it, vi } from 'vitest';
import { driveToGoal, waitForRunningWork, WORK_CHECK_INS_MIN, type RunningWork } from '../run/goalDriver';

// The goal judge waits while a background command or helper of the run is at work, and checks in at 30 minutes, an hour, then
// every two hours. A "minute" is a tick of `unitMs` here, so the schedule runs in milliseconds.
const UNIT = 10;

/** Work that is still going for the first `busyFor` reads, then clear. */
function workFor(busyFor: number, items: RunningWork = { jobs: [], helpers: ['helper h-1'] }) {
  let reads = 0;
  return vi.fn((): RunningWork => (reads++ < busyFor ? items : { jobs: [], helpers: [] }));
}

describe('waitForRunningWork', () => {
  it('returns at once when nothing is at work', async () => {
    const ctx = { runId: 'r', emit: vi.fn() } as never;
    expect(await waitForRunningWork(ctx, { unitMs: UNIT, work: () => ({ jobs: [], helpers: [] }) })).toBe('clear');
  });

  it('waits for a job and a helper to finish, then reports clear', async () => {
    const emit = vi.fn(async () => undefined);
    const ctx = { runId: 'r', emit } as never;
    const work = workFor(20, { jobs: ['command job:1: npm test'], helpers: ['helper h-2'] });
    expect(await waitForRunningWork(ctx, { unitMs: UNIT, work })).toBe('clear');
    expect(work.mock.calls.length).toBeGreaterThan(20);
  });

  it('checks in once at 30 minutes, once at an hour, then every two hours (checks are at least that far apart)', async () => {
    expect(WORK_CHECK_INS_MIN).toEqual([30, 60]);
    const emit = vi.fn(async (_event: unknown) => undefined);
    const ctx = { runId: 'r', emit } as never;
    // Busy until about 200 minutes of fake time has passed: with a 10 ms unit, that is 2 s of real time.
    const started = Date.now();
    await waitForRunningWork(ctx, { unitMs: UNIT, work: () => (Date.now() - started < 200 * UNIT ? { jobs: [], helpers: ['helper h-9'] } : { jobs: [], helpers: [] }) });
    const titles = emit.mock.calls.map((call) => (call[0] as { status: { title: string } }).status.title);
    // 30 and 60 min are due, then 180: three check-ins before 200 minutes.
    expect(titles.length).toBeGreaterThanOrEqual(3);
    expect(titles[0]).toMatch(/Still waiting for 1 background item before judging the goal \((3\d|\d\d)? ?min/);
  }, 10_000);

  it('goes on when a command has gone quiet: a development server never ends', async () => {
    const ctx = { runId: 'r', emit: vi.fn(async () => undefined) } as never;
    const started = Date.now();
    expect(await waitForRunningWork(ctx, { unitMs: UNIT, work: () => ({ jobs: ['command job:3: npm run dev'], helpers: [], printed: 120 }) })).toBe('clear');
    expect(Date.now() - started).toBeGreaterThanOrEqual(3 * UNIT);
    // One that prints for ever is let go at the limit.
    let printed = 0;
    expect(await waitForRunningWork(ctx, { unitMs: UNIT, work: () => ({ jobs: ['command job:4: tail -f log'], helpers: [], printed: (printed += 1) }) })).toBe('clear');
  });

  it('stops when the run is stopped, and does not report clear', async () => {
    const controller = new AbortController();
    const ctx = { runId: 'r', emit: vi.fn(async () => undefined) } as never;
    const pending = waitForRunningWork(ctx, { unitMs: UNIT, signal: controller.signal, work: () => ({ jobs: [], helpers: ['helper h-2'] }) });
    controller.abort();
    expect(await pending).toBe('aborted');
  });
});

describe('the judge in driveToGoal', () => {
  it('is not asked while work is going, and is asked once the work has ended', async () => {
    const judge = vi.fn(async () => ({ met: true, reason: 'the tests pass' }));
    const ok = { completed: true, success: true, summary: 'done', stopReason: 'completed' as const };
    const goal = { sessionId: 'goal-wait', condition: 'the tests pass', runId: 'r', checklist: ['R1: tests pass'] } as never;
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(async () => undefined), emitRuntime: vi.fn(async () => undefined) };
    const work = workFor(5);
    await driveToGoal({ goal, loop: { run: async () => ok, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge, independent: (async () => null) as never, runningWork: work, waitUnitMs: UNIT });
    expect(judge).toHaveBeenCalledTimes(1);
    // The judge's call came after the work read clear: the last read of the work is the clear one.
    expect(work.mock.calls.length).toBeGreaterThan(5);
    expect(judge.mock.invocationCallOrder[0]!).toBeGreaterThan(work.mock.invocationCallOrder[4]!);
  });
});
