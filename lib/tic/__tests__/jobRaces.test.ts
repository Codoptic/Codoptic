// @vitest-environment node
/**
 * Jobs that start together, a holder that ends as a job is added, an unreadable jobs file, and the length of the list.
 */
import { describe, expect, it, vi } from 'vitest';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { listJobs, startJob, stopJob, waitForJobEnd, type JobSpec } from '../jobs';
import { ticFolder } from '../store';
import { useStateDir } from './adversary-harness';

useStateDir();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A browser job that runs until it is stopped, counting how many times a run began. */
function browserJob(counter: { started: number }): JobSpec {
  return {
    name: 'Browser job',
    kind: 'browser',
    holds: 'browser',
    run: (run) => { counter.started += 1; return new Promise((resolve) => run.signal.addEventListener('abort', () => resolve({ state: 'done', summary: 'x' }))); },
  };
}

describe('two jobs that want the browser at the same moment', () => {
  it('only one runs; the other waits and starts when the first is stopped', async () => {
    const tic = 'tic_race_together';
    const counter = { started: 0 };
    const [first, second] = await Promise.all([startJob(tic, browserJob(counter)), startJob(tic, browserJob(counter))]);
    // One starts, however slow the machine; the pause after it is for the other, which must not.
    await vi.waitFor(() => expect(counter.started).toBe(1), { timeout: 2000 });
    await sleep(50);
    expect(counter.started).toBe(1);
    const states = (await listJobs(tic)).map((job) => job.state).sort();
    expect(states).toEqual(['running', 'waiting']);
    await stopJob(tic, first.id);
    await waitForJobEnd(first.id);
    await vi.waitFor(() => expect(counter.started).toBe(2), { timeout: 2000 });
    await stopJob(tic, second.id);
    await waitForJobEnd(second.id);
  });
});

describe('a holder that ends while a new job is being added', () => {
  it('the new job still runs, and is not left waiting for ever', async () => {
    const tic = 'tic_race_handover';
    const counter = { started: 0 };
    const holder = await startJob(tic, browserJob({ started: 0 }));
    // The holder ends at the same moment the next job is added: the next job must still be queued and started.
    const [next] = await Promise.all([startJob(tic, browserJob(counter)), stopJob(tic, holder.id)]);
    await waitForJobEnd(holder.id);
    await vi.waitFor(() => expect(counter.started).toBe(1), { timeout: 2000 });
    await stopJob(tic, next.id);
    await waitForJobEnd(next.id);
  });
});

describe('an unreadable jobs file', () => {
  it('is kept aside and said so in the log, and is not overwritten by the next save', async () => {
    const tic = 'tic_race_bad_file';
    await mkdir(ticFolder(tic), { recursive: true });
    const bad = '{"jobs": [ this is not json';
    await writeFile(path.join(ticFolder(tic), 'jobs.json'), bad);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const job = await startJob(tic, { name: 'Fresh', kind: 'task', run: async () => ({ state: 'done', summary: 'x' }) });
    await waitForJobEnd(job.id);
    const kept = (await readdir(ticFolder(tic))).filter((name) => name.startsWith('jobs.json.corrupt'));
    expect(kept).toHaveLength(1);
    expect(await import('node:fs/promises').then((fs) => fs.readFile(path.join(ticFolder(tic), kept[0]!), 'utf8'))).toBe(bad);
    expect(warn.mock.calls.flat().join(' ')).toContain('could not be read');
    warn.mockRestore();
  });
});

describe('the list of jobs', () => {
  it('keeps the newest 50 finished jobs, and never drops a running, waiting or lost one', async () => {
    const tic = 'tic_race_prune';
    await mkdir(ticFolder(tic), { recursive: true });
    const finished = Array.from({ length: 120 }, (_, index) => ({ id: `job_done_${index}`, name: `Done ${index}`, kind: 'task', state: 'done', progress: 'Done.', startedAt: index, updatedAt: index, trail: [] }));
    const lost = { id: 'job_lost', name: 'Lost one', kind: 'task', state: 'lost', progress: 'Cut off.', startedAt: 1, updatedAt: 1, trail: [], safe: true };
    await writeFile(path.join(ticFolder(tic), 'jobs.json'), JSON.stringify({ jobs: [...finished, lost] }));
    const job = await startJob(tic, { name: 'New', kind: 'task', run: async () => ({ state: 'done', summary: 'x' }) });
    await waitForJobEnd(job.id);
    const jobs = await listJobs(tic);
    expect(jobs.filter((item) => item.state === 'done').length).toBeLessThanOrEqual(51);
    expect(jobs.find((item) => item.id === 'job_lost')).toBeDefined();
    expect(jobs.find((item) => item.id === job.id)).toBeDefined();
    // The newest finished ones are the ones kept.
    expect(jobs.find((item) => item.id === 'job_done_119')).toBeDefined();
    expect(jobs.find((item) => item.id === 'job_done_0')).toBeUndefined();
  });
});
