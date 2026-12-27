import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendJobOutput, completeJob, getBackgroundJob, resetBackgroundJobs, startBackgroundJob } from '../backgroundJobs';
import { noteRunCommand, forgetRunCommands } from '../loopJournal/evidence';
import { STAGES, journalDigest } from '../loopJournal/journal';
import { loopJournalTool } from '../loopJournal/tool';
import { loadJournal } from '../loopJournal/store';
import type { CodeAgentContext } from '../tools/context';
import { armWake, cancelWake, type WakeDeps } from '../wakes/dispatcher';
import { listMonitors, monitorsOf, resetLiveMonitors, restoreMonitors, startMonitor, stopMonitor, type MonitorDeps } from '../wakes/monitors';
import { listWakes, loadWake, type Wake } from '../wakes/store';

// A ten-day run, on a fake clock: the conversation wakes itself 200 times, through two restarts, a compaction, a repeated failure,
// a burst of lines, and the end of a watched command. The real dispatcher, monitors, journal and carry run; only time and the model
// are simulated. The model's part is one scripted turn per wake.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const SESSION = 'sim-ten-days';
const RUN = 'sim-run';
const WAKES = 200;
const realDelay = (ms: number) => new Promise<void>((done) => globalThis.setTimeout(done, ms));

interface Seen {
  at: number;
  kind: 'tick' | 'monitor';
  message: string;
  notice: string;
}

/** The world a run lives in: what it was told, and where its journal stands. */
class World {
  seen: Seen[] = [];
  inFlight = 0;
  ticks = 0;
  finished = false;
  /** The conversation has a wait, or is in a turn that will leave one. */
  waiting = false;
  round = 0;
  ctx: CodeAgentContext;
  root: string;
  constructor(root: string) {
    this.root = root;
    this.ctx = { root, runId: RUN, sessionId: SESSION, projectId: 'sim', isSubagent: false } as unknown as CodeAgentContext;
  }
}

const deps = (w: World): WakeDeps => ({
  now: () => Date.now(),
  wake: async (wake: Wake, message: string, notice: string) => {
    w.inFlight += 1;
    try {
      w.seen.push({ at: Date.now(), kind: 'tick', message, notice });
      w.ticks += 1;
      await turn(w, wake);
      return 'started';
    } finally {
      w.inFlight -= 1;
    }
  },
  tellQuiet: async () => undefined,
});

const monitorDeps = (w: World): MonitorDeps => ({
  now: () => Date.now(),
  wake: async (_session, _run, message, notice) => {
    w.inFlight += 1;
    try {
      w.seen.push({ at: Date.now(), kind: 'monitor', message, notice });
      return 'started';
    } finally {
      w.inFlight -= 1;
    }
  },
});

/** The model's turn for one wake: one full round of the journal, then the next wait (or the end, when the work is done). */
async function turn(w: World, wake: Wake): Promise<void> {
  if (w.finished) return;
  w.round += 1;
  const n = w.round;
  // Every sixth wake changes a file; the five before it change none.
  const changed = n % 6 === 0;
  const failing = n === 50 || n === 51;
  const passing = n === WAKES;
  noteRunCommand(SESSION, 'npm test', passing ? 0 : 1);
  const signature = failing ? 'auth.test: token expired' : `round ${n} open item`;
  for (const stage of STAGES) {
    const input: Record<string, unknown> = { do: 'record', stage, summary: `${stage} for round ${n}: read 3 files, 2 checks ran` };
    if (stage === 'Evaluate' || stage === 'Audit') input.findings = passing ? 0 : 1;
    if (stage === 'Revalidate') Object.assign(input, { acceptance: passing ? 'pass' : 'fail', open: passing ? 0 : 1, ...(passing ? {} : { signature }) });
    const out = await loopJournalTool({ id: `r${n}-${stage}`, name: 'loop_journal', input }, w.ctx);
    if (out.isError) throw new Error(`round ${n} ${stage}: ${out.content}`);
  }
  const decided = await loopJournalTool({ id: `d${n}`, name: 'loop_journal', input: { do: 'decide' } }, w.ctx);
  if (decided.isError) throw new Error(`round ${n} decide: ${decided.content}`);
  if (passing) {
    w.finished = true;
    return;
  }
  const quiet = changed ? 0 : wake.quiet + 1;
  // The wait the model asks for: two hours after a changed round, and longer after each quiet one, as the wake advises.
  const minutes = changed ? 120 : quiet > 1 ? 60 : 40;
  await armWake({ ...base(), projectRoot: w.root, reason: 'work through the journal', armedAt: Date.now(), dueAt: Date.now() + minutes * MIN, count: wake.count + 1, quiet }, deps(w));
}

const base = () => ({ version: 1 as const, sessionId: SESSION, runId: RUN, projectRoot: '', projectName: 'sim' });

/** Lets a wake's file reads and writes finish; fake timers do not stop real I/O. Waits until nothing changes for a while. */
async function settle(w: World): Promise<void> {
  let last = '';
  let steady = 0;
  for (let i = 0; i < 60 && steady < 2; i += 1) {
    await realDelay(4);
    const now = `${w.seen.length}:${w.inFlight}:${w.ticks}`;
    if (now === last && w.inFlight === 0) steady += 1;
    else {
      steady = 0;
      last = now;
    }
  }
}

/** Moves the fake clock to `target`, letting each wake that falls due run on its way. */
async function advance(w: World, target: number): Promise<void> {
  for (let guard = 0; Date.now() < target; guard += 1) {
    if (guard > 5_000) throw new Error(`the clock did not reach the target (at ${new Date(Date.now()).toISOString()})`);
    let next = (await loadWake(SESSION))?.dueAt;
    // Between a wake being taken and the next one being saved there is none on disk. On a busy computer the clock then passed a
    // whole day in one step; the turn is given time to finish first.
    for (let tries = 0; tries < 2_000 && next === undefined && w.waiting && !w.finished; tries += 1) {
      await realDelay(10);
      next = (await loadWake(SESSION))?.dueAt;
    }
    // A wake due now (not yet taken) is given a millisecond; the next one is waited for, never passed.
    // Taken for "nothing before the target", one that was due already let a busy computer skip 18 hours.
    const stop = next === undefined ? target : Math.min(next, target);
    await vi.advanceTimersByTimeAsync(Math.max(1, stop - Date.now()));
    await settle(w);
  }
}

/** A restart: every live watch goes, the server's jobs with it, and what was saved is watched again. */
async function restart(w: World, jobsSurvive: boolean): Promise<void> {
  resetLiveMonitors();
  if (!jobsSurvive) resetBackgroundJobs();
  await restoreMonitors(monitorDeps(w), !jobsSurvive);
  await settle(w);
  for (const wake of await listWakes()) await armWake(wake, deps(w));
  await settle(w);
}

/** A burst: fifty lines in two seconds. */
async function burst(w: World, jobId: string): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    appendJobOutput(jobId, `event ${i} from the watched command\n`);
    await vi.advanceTimersByTimeAsync(40);
  }
  await settle(w);
}

/** Calls the conversation's wait off and stops its watches: what a Stop does. */
async function stopEverything(w: World): Promise<void> {
  w.waiting = false;
  await cancelWake(SESSION);
  for (const monitor of await monitorsOf(SESSION)) {
    const stopped = await stopMonitor(SESSION, monitor.id);
    if (stopped?.ownsJob && stopped.jobId) completeJob(stopped.jobId, { stopped: true });
    else if (stopped?.jobId) completeJob(stopped.jobId, { stopped: true });
  }
  await settle(w);
}

let dir: string;
const saved = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true, now: new Date('2026-12-01T09:00:00+11:00') });
  dir = await mkdtemp(path.join(os.tmpdir(), 'longrun-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  await mkdir(path.join(dir, 'project'));
  await writeFile(path.join(dir, 'project', 'README.md'), '# long run\n');
  resetBackgroundJobs();
  forgetRunCommands(SESSION);
});

afterEach(async () => {
  resetLiveMonitors();
  for (const wake of await listWakes()) await cancelWake(wake.sessionId);
  for (const monitor of await listMonitors()) await stopMonitor(monitor.sessionId, monitor.id);
  vi.useRealTimers();
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** Starts the conversation: a first wait, and a watch on a background command. */
async function start(w: World): Promise<string> {
  const job = startBackgroundJob('npm run watch', undefined, RUN);
  await startMonitor({ id: `mon-${job.jobId}`, sessionId: SESSION, runId: RUN, projectRoot: w.root, projectName: 'sim', reason: 'the dev watch', source: { kind: 'job', jobId: job.jobId } }, monitorDeps(w));
  await armWake({ ...base(), projectRoot: w.root, reason: 'work through the journal', armedAt: Date.now(), dueAt: Date.now() + 5 * MIN, count: 0, quiet: 0 }, deps(w));
  w.waiting = true;
  await settle(w);
  return job.jobId;
}

const ticks = (w: World) => w.seen.filter((item) => item.kind === 'tick');
const monitorWakes = (w: World) => w.seen.filter((item) => item.kind === 'monitor');

describe('a run over ten simulated days', () => {
  it('wakes itself 200 times, survives restarts, a compaction, a repeated failure, a burst and an ended command, then stops by itself', async () => {
    const w = new World(path.join(dir, 'project'));
    const t0 = Date.now();
    let jobId = await start(w);
    const at = (days: number) => t0 + days * DAY;
    // Days 2 to 7 hold the scripted events; the wakes run between them.
    await advance(w, at(2));
    await burst(w, jobId);
    await advance(w, at(3));
    // Restart one: the watched command is lost with the server, and the monitor says so.
    await restart(w, false);
    jobId = startBackgroundJob('npm run watch again', undefined, RUN).jobId;
    await startMonitor({ id: `mon-${jobId}`, sessionId: SESSION, runId: RUN, projectRoot: w.root, projectName: 'sim', reason: 'the dev watch again', source: { kind: 'job', jobId } }, monitorDeps(w));
    await advance(w, at(4));
    // Compaction: the journal's last rounds are what the summary gets.
    const journal = await loadJournal(SESSION);
    expect(journalDigest(journal)).toMatch(/Loop journal, \d+ round/);
    expect(journal.rounds.length).toBeGreaterThan(0);
    await advance(w, at(5));
    await burst(w, jobId);
    await advance(w, at(6));
    // Restart two: the job is still running, so its watch goes on.
    await restart(w, true);
    await advance(w, at(7));
    completeJob(jobId, { exitCode: 0 });
    await settle(w);
    await advance(w, at(11));

    // Ten days, two hundred wakes, and the run ends by itself at the last round.
    expect(ticks(w)).toHaveLength(WAKES);
    expect(w.finished).toBe(true);
    expect(ticks(w).every((item) => /Standing recipe \(built in\)/.test(item.message))).toBe(true);
    const gaps = ticks(w).slice(1).map((item, index) => item.at - ticks(w)[index]!.at);
    // The clock also moves with real time (shouldAdvanceTime), so a gap may run a little over its target: a minute is allowed.
    expect(Math.max(...gaps)).toBeLessThanOrEqual(2 * HOUR + MIN);
    expect(gaps.filter((gap) => Math.abs(gap - HOUR) < MIN)).not.toHaveLength(0);
    expect(ticks(w).some((item) => /^Nothing new after/.test(item.notice))).toBe(true);
    expect(ticks(w).at(-1)!.at - t0).toBeLessThanOrEqual(11 * DAY);
    expect(ticks(w).at(-1)!.at - t0).toBeGreaterThan(7 * DAY);

    // The burst woke once; the restart said the command ended; the ended command said so, with its exit status.
    const burstWakes = monitorWakes(w).filter((item) => /saw 50 new lines/.test(item.message));
    expect(burstWakes).toHaveLength(2);
    expect(monitorWakes(w).some((item) => /ended when the server restarted/.test(item.message))).toBe(true);
    expect(monitorWakes(w).some((item) => /has ended/.test(item.message) && /exit code 0/.test(item.message))).toBe(true);
    expect(await listMonitors()).toHaveLength(0);

    // The journal: 200 rounds; round 51 saw round 50's failure again and asked for another approach; only the last one completed.
    const final = await loadJournal(SESSION);
    expect(final.rounds).toHaveLength(WAKES);
    expect(final.rounds[50]!.decision).toBe('change_approach');
    expect(final.rounds.slice(0, -1).every((round) => round.decision !== 'complete')).toBe(true);
    expect(final.rounds.at(-1)!.decision).toBe('complete');
    // Nothing more wakes once the work is done, and nothing is left waiting.
    const before = w.seen.length;
    await advance(w, at(12));
    expect(w.seen.length).toBe(before);
    expect(await loadWake(SESSION)).toBeNull();
  }, 300_000);
});

// Stop at each point: a Stop, at any point of the run, leaves nothing that wakes the conversation again.
describe('Stop at each point', () => {
  const stopPoints: Array<{ name: string; run: (w: World) => Promise<void> }> = [
    { name: 'during a quiet wait', run: async (w) => { await advance(w, Date.now() + 3 * HOUR); } },
    { name: 'during a burst, before its batch goes out', run: async (w) => { await advance(w, Date.now() + 2 * HOUR); } },
    { name: 'right after a restart', run: async (w) => { await advance(w, Date.now() + 2 * HOUR); await restart(w, false); } },
    { name: 'during the repeated failure', run: async (w) => { await advance(w, Date.now() + 2 * DAY); } },
  ];

  for (const point of stopPoints) {
    it(`stopped ${point.name}: nothing wakes it afterwards`, async () => {
      const w = new World(path.join(dir, 'project'));
      const jobId = await start(w);
      await point.run(w);
      if (point.name.startsWith('during a burst')) {
        await burst(w, jobId);
      }
      await stopEverything(w);
      const seen = w.seen.length;
      const tickCount = ticks(w).length;
      await vi.advanceTimersByTimeAsync(3 * DAY);
      await settle(w);
      expect(w.seen.length).toBe(seen);
      expect(ticks(w).length).toBe(tickCount);
      expect(await loadWake(SESSION)).toBeNull();
      expect(await listMonitors()).toHaveLength(0);
    }, 120_000);
  }
});

// A stop with the wait still set and no monitor: the conversation stays asleep until someone writes to it.
describe('a Stop after the ended command', () => {
  it('leaves the conversation asleep, not woken by the end of its job', async () => {
    const w = new World(path.join(dir, 'project'));
    const jobId = await start(w);
    completeJob(jobId, { exitCode: 0 });
    await settle(w);
    expect(monitorWakes(w).some((item) => /has ended/.test(item.message))).toBe(true);
    await stopEverything(w);
    expect(getBackgroundJob(jobId)?.done).toBe(true);
  }, 60_000);
});

// Helper coverage: stages are the ten in order; a turn writes one record per stage.
describe('the simulated journal', () => {
  it('has the ten stages in the fixed order', () => {
    expect(STAGES).toHaveLength(10);
    expect(STAGES[0]).toBe('Investigate');
    expect(STAGES.at(-1)).toBe('Revalidate');
  });
});
