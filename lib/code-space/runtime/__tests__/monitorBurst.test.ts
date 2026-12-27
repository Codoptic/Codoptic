import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendJobOutput, completeJob, resetBackgroundJobs, startBackgroundJob } from '../backgroundJobs';
import { listMonitors, resetLiveMonitors, startMonitor, stopMonitor, type MonitorDeps, type WakeOutcome } from '../wakes/monitors';

// A burst of output shows the start (for context) and the end, where the failure summary is. The middle is counted and says how to read it.

let dir: string;
let root: string;
const saved = process.env.CODOPTIC_STATE_DIR;
const realDelay = globalThis.setTimeout;
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => realDelay(resolve, 10));
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  dir = await mkdtemp(path.join(os.tmpdir(), 'monitor-burst-'));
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

function harness(outcome: WakeOutcome = 'started') {
  const wakes: Array<{ message: string; notice: string }> = [];
  const deps: MonitorDeps = {
    now: () => Date.now(),
    wake: vi.fn(async (_s: string, _r: string, message: string) => {
      wakes.push({ message, notice: '' });
      return outcome;
    }),
  };
  return { wakes, deps };
}

const SESSION = 'burst-session';
const RUN = 'burst-run';

describe('a burst of monitor output', () => {
  it('while the job still runs, shows its first lines, its last lines and how many lie between', async () => {
    const job = startBackgroundJob('npm test', undefined, RUN);
    const h = harness();
    await startMonitor({ id: `m-${job.jobId}`, sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'the tests', source: { kind: 'job', jobId: job.jobId } } as never, h.deps);
    const text = Array.from({ length: 200 }, (_, i) => `test ${i} ok`).concat(['Tests: 3 failed']).join('\n') + '\n';
    appendJobOutput(job.jobId, text);
    await vi.advanceTimersByTimeAsync(40_000);
    await settle();
    expect(h.wakes).toHaveLength(1);
    const message = h.wakes[0]!.message;
    expect(message).toContain('Tests: 3 failed');
    expect(message).toContain('test 0 ok');
    expect(message).toMatch(/\[\d+ lines? between not shown[^\]]*job_output[^\]]*\]/);
    expect(message).not.toContain('test 100 ok');
    completeJob(job.jobId, { exitCode: 1 });
  });

  it('once the job has ended, its last line (the note) and the end of the output are shown with the count of those left out', async () => {
    const job = startBackgroundJob('npm test', undefined, RUN);
    const h = harness();
    await startMonitor({ id: `m-${job.jobId}`, sessionId: SESSION, runId: RUN, projectRoot: root, projectName: 'p', reason: 'the tests', source: { kind: 'job', jobId: job.jobId } } as never, h.deps);
    appendJobOutput(job.jobId, Array.from({ length: 200 }, (_, i) => `test ${i} ok`).concat(['Tests: 3 failed']).join('\n') + '\n');
    completeJob(job.jobId, { exitCode: 1 });
    await vi.advanceTimersByTimeAsync(40_000);
    await settle();
    const message = h.wakes.at(-1)!.message;
    expect(message).toContain('Tests: 3 failed');
    expect(message).toMatch(/\[\d+ lines? between not shown/);
  });
});
