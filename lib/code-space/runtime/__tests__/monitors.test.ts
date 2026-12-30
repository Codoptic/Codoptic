import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendJobOutput, completeJob, resetBackgroundJobs, startBackgroundJob } from '../backgroundJobs';
import { listMonitors, monitorsOf, resetLiveMonitors, restoreMonitors, startMonitor, stopMonitor, type MonitorDeps, type WakeOutcome } from '../wakes/monitors';

let dir: string;
let root: string;
const saved = process.env.CODOPTIC_STATE_DIR;
const SESSION = 'mon-session';
const RUN = 'mon-run';

// Captured before fake timers are installed: settling waits on real time, because a flush reads files.
const realDelay = globalThis.setTimeout;
/** Lets a flush's file reads and writes finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => realDelay(resolve, 10));
}

function harness(outcome: WakeOutcome | (() => WakeOutcome) = 'started') {
  const wakes: Array<{ message: string; notice: string }> = [];
  const deps: MonitorDeps = {
    now: () => Date.now(),
    wake: vi.fn(async (_s: string, _r: string, message: string, notice: string) => {
      wakes.push({ message, notice });
      return typeof outcome === 'function' ? outcome() : outcome;
    }),
  };
  return { wakes, deps };
}

const lines = (text: string) => text.split('\n').filter(Boolean);
const fresh = (wakes: Array<{ message: string }>) => wakes.map((wake) => wake.message.match(/<monitor_output>\n([\s\S]*?)\n(?:\[[^\]]*\]\n)?<\/monitor_output>/)?.[1] ?? '');

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  dir = await mkdtemp(path.join(os.tmpdir(), 'monitors-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  resetBackgroundJobs();
});
afterEach(async () => {
  resetLiveMonitors();
  for (const monitor of await listMonitors()) await stopMonitor(monitor.sessionId, monitor.id);
  vi.useRealTimers();
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function watch(reason = 'the build', pattern?: string) {
  const job = startBackgroundJob('npm run watch', undefined, RUN);
  const h = harness();
  const monitor = await startMonitor({ id: `m-${job.jobId}`, sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason, source: { kind: 'job', jobId: job.jobId, pattern } }, h.deps);
  return { job, h, monitor };
}

describe('a monitor on a background command', () => {
  it('wakes with only the lines printed since the last wake', async () => {
    const { job, h } = await watch();
    appendJobOutput(job.jobId, 'compiled\nwarning: a\n');
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(h.wakes).toHaveLength(1);
    expect(fresh(h.wakes)[0]).toBe('compiled\nwarning: a');
    appendJobOutput(job.jobId, 'error: b\n');
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(h.wakes).toHaveLength(2);
    expect(fresh(h.wakes)[1]).toBe('error: b');
    expect(h.wakes[1]!.message).toMatch(/That is output from a watched command/);
  });

  it('a burst of lines wakes once, after it goes quiet', async () => {
    const { job, h } = await watch();
    for (let i = 0; i < 50; i += 1) {
      appendJobOutput(job.jobId, `line ${i}\n`);
      await vi.advanceTimersByTimeAsync(40);
    }
    await vi.advanceTimersByTimeAsync(4_000);
    await settle();
    expect(h.wakes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0]!.notice).toBe('Monitor: 50 new lines (the build)');
    expect(h.wakes[0]!.message).toMatch(/line 49/);
  });

  it('a steady stream wakes at most once per 30 seconds, not once per line', async () => {
    const { job, h } = await watch();
    for (let i = 0; i < 100; i += 1) {
      appendJobOutput(job.jobId, `tick ${i}\n`);
      await vi.advanceTimersByTimeAsync(1_000);
      await settle();
    }
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(h.wakes.length).toBeGreaterThanOrEqual(3);
    expect(h.wakes.length).toBeLessThanOrEqual(5);
    const total = fresh(h.wakes).join('\n').split('\n').length;
    expect(total).toBe(100);
  });

  it('wakes only for lines that match its pattern', async () => {
    const { job, h } = await watch('errors only', 'error');
    appendJobOutput(job.jobId, 'ok 1\nerror: boom\nok 2\n');
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(fresh(h.wakes)).toEqual(['error: boom']);
  });

  it('ends when the command ends, with its exit status, and is gone from disk', async () => {
    const { job, h } = await watch();
    appendJobOutput(job.jobId, 'last words\n');
    completeJob(job.jobId, { exitCode: 2 });
    await settle();
    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0]!.message).toMatch(/has ended/);
    expect(h.wakes[0]!.message).toMatch(/exit code 2/);
    expect(h.wakes[0]!.message).toMatch(/last words/);
    expect(await listMonitors()).toHaveLength(0);
    appendJobOutput(job.jobId, 'after the end\n');
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(h.wakes).toHaveLength(1);
  });

  it('stops when told to, and then wakes nothing', async () => {
    const { job, h, monitor } = await watch();
    expect(await monitorsOf(SESSION)).toHaveLength(1);
    const stopped = await stopMonitor(SESSION, monitor.id);
    expect(stopped?.id).toBe(monitor.id);
    expect(await stopMonitor(SESSION, monitor.id)).toBeNull();
    appendJobOutput(job.jobId, 'after stop\n');
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(h.wakes).toHaveLength(0);
  });

  it('will not stop another conversation\'s monitor', async () => {
    const { monitor } = await watch();
    expect(await stopMonitor('someone-else', monitor.id)).toBeNull();
    expect(await listMonitors()).toHaveLength(1);
  });

  it('retries a busy conversation a minute later, and keeps the lines', async () => {
    let answer: WakeOutcome = 'busy';
    const { job, h } = await watch();
    // A second harness whose wake reports busy once: the first flush is refused.
    const busy = harness(() => { const value = answer; answer = 'started'; return value; });
    await stopMonitor(SESSION, (await listMonitors())[0]!.id);
    await startMonitor({ id: 'm-busy', sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'retry', source: { kind: 'job', jobId: job.jobId } }, busy.deps);
    appendJobOutput(job.jobId, 'keep me\n');
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(busy.wakes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(busy.wakes).toHaveLength(2);
    expect(fresh(busy.wakes)[1]).toBe('keep me');
    expect(h.wakes).toHaveLength(0);
  });

  it('keeps its last word until the conversation has it', async () => {
    let answer: WakeOutcome = 'busy';
    const { job } = await watch();
    await stopMonitor(SESSION, (await listMonitors())[0]!.id);
    const busy = harness(() => answer);
    await startMonitor({ id: 'm-last', sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'the build', source: { kind: 'job', jobId: job.jobId } }, busy.deps);
    appendJobOutput(job.jobId, 'compiled\nand a line without its end');
    completeJob(job.jobId, { exitCode: 1 });
    await settle();
    expect(busy.wakes).toHaveLength(1);
    expect(await listMonitors()).toHaveLength(1);
    answer = 'started';
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(fresh(busy.wakes)[1]).toMatch(/^compiled\nand a line without its end\nThe command ended with exit code 1/);
    expect(await listMonitors()).toHaveLength(0);
  });

  it('shows a line only when it is whole', async () => {
    const { job, h } = await watch('errors', 'ERROR');
    appendJobOutput(job.jobId, 'ERR');
    await vi.advanceTimersByTimeAsync(6_000);
    appendJobOutput(job.jobId, 'OR in a.ts\n');
    await vi.advanceTimersByTimeAsync(6_000);
    await settle();
    expect(fresh(h.wakes)).toEqual(['ERROR in a.ts']);
  });

  it('keeps its lines and tries again when its conversation is gone, and is removed only once the conversation takes them', async () => {
    const { job } = await watch();
    let answer: WakeOutcome = 'gone';
    const gone = harness(() => answer);
    await stopMonitor(SESSION, (await listMonitors())[0]!.id);
    await startMonitor({ id: 'm-gone', sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'x', source: { kind: 'job', jobId: job.jobId } }, gone.deps);
    appendJobOutput(job.jobId, 'orphan\n');
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(gone.wakes).toHaveLength(1);
    expect(await listMonitors()).toHaveLength(1);
    answer = 'started';
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(gone.wakes).toHaveLength(2);
    expect(fresh(gone.wakes)[1]).toBe('orphan');
  });

  it('tells the person once after five tries that found the conversation gone', async () => {
    const { job } = await watch();
    const tellLost = vi.fn(async () => undefined);
    const gone = { wakes: [] as Array<{ message: string; notice: string }>, deps: { ...harness('gone').deps, tellLost } as MonitorDeps };
    await stopMonitor(SESSION, (await listMonitors())[0]!.id);
    await startMonitor({ id: 'm-lost', sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'x', source: { kind: 'job', jobId: job.jobId } }, gone.deps);
    appendJobOutput(job.jobId, 'orphan\n');
    for (let minute = 0; minute < 8; minute += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      await settle();
    }
    expect(tellLost).toHaveBeenCalledTimes(1);
  });
});

describe('restarts', () => {
  it('says the watched command ended with the restart and offers to start it again; file monitors go on', async () => {
    const job = startBackgroundJob('npm run dev', undefined, RUN);
    const first = harness();
    await startMonitor({ id: 'm-restart', sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'dev server', source: { kind: 'job', jobId: job.jobId } }, first.deps);
    // The server stops: its memory is gone and the job is no longer on record.
    resetLiveMonitors();
    resetBackgroundJobs();
    const after = harness();
    await restoreMonitors(after.deps);
    await settle();
    expect(after.wakes).toHaveLength(1);
    expect(after.wakes[0]!.message).toMatch(/ended when the server restarted: npm run dev/);
    expect(after.wakes[0]!.message).toMatch(/Start it again with monitor/);
    expect(await listMonitors()).toHaveLength(0);
  });

  it('a live monitor survives a restart and keeps watching its job', async () => {
    const job = startBackgroundJob('npm run watch', undefined, RUN);
    const first = harness();
    await startMonitor({ id: 'm-live', sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'watch', source: { kind: 'job', jobId: job.jobId } }, first.deps);
    appendJobOutput(job.jobId, 'before restart\n');
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(first.wakes).toHaveLength(1);
    // A restart with the job still running (its output is kept on disk, so it reads back): the monitor goes on.
    resetLiveMonitors();
    const after = harness();
    await restoreMonitors(after.deps, false);
    await settle();
    expect(after.wakes).toHaveLength(0);
    appendJobOutput(job.jobId, 'after restart\n');
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(fresh(after.wakes)).toEqual(['after restart']);
  });

  it('a monitor whose job finished before the restart says so, and is not replayed', async () => {
    const job = startBackgroundJob('npm test', undefined, RUN);
    const before = harness();
    await startMonitor({ id: 'm-done', sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'tests', source: { kind: 'job', jobId: job.jobId } }, before.deps);
    completeJob(job.jobId, { exitCode: 0 });
    // The job ends while the server is up: its own watch says so first (it is async, so wait for it), then the restart comes.
    for (let i = 0; i < 200 && before.wakes.length === 0; i += 1) await new Promise((resolve) => realDelay(resolve, 10));
    await settle();
    resetLiveMonitors();
    const after = harness();
    await restoreMonitors(after.deps, false);
    await settle();
    // Said once in all, with its final output, and never replayed after the restart.
    expect(before.wakes.length + after.wakes.length).toBe(1);
    expect([...before.wakes, ...after.wakes][0]!.message).toMatch(/has ended/);
    expect(await listMonitors()).toHaveLength(0);
  });
});

describe('a file monitor', () => {
  it('watches a file whose folder is made after the monitor starts, and wakes for what changed', async () => {
    const h = harness();
    await startMonitor({ id: 'm-late', sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'later', source: { kind: 'file', path: 'later/notes.md' } }, h.deps);
    await mkdir(path.join(root, 'later'));
    await writeFile(path.join(root, 'later', 'notes.md'), 'one');
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(h.wakes.map((wake) => wake.message).join('\n')).toContain('later/notes.md changed.');
  });

  it('is on disk with its stamp and is listed for its conversation', async () => {
    await writeFile(path.join(root, 'notes.md'), 'one');
    const h = harness();
    await startMonitor({ id: 'm-file', sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'notes', source: { kind: 'file', path: 'notes.md' } }, h.deps);
    const found = await monitorsOf(SESSION);
    expect(found).toMatchObject([{ kind: 'file', path: 'notes.md' }]);
    expect(found[0]!.stamp).toBeTruthy();
  });
});
