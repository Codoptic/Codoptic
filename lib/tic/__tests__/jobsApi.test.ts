// @vitest-environment node
/**
 * The job page's Stop and Continue go through the app's own action path, and a job that cannot run again is refused with words.
 */
import { describe, expect, it } from 'vitest';
import { performTicAction, TicActionSchema } from '../api';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { listJobs, startJob, waitForJobEnd } from '../jobs';
import { firstTic, ticFolder } from '../store';
import { useStateDir } from './adversary-harness';

useStateDir();

describe('the job page acts on jobs through the app', () => {
  it('Stop stops a running job, and the job reads as stopped', async () => {
    const tic = await firstTic();
    const job = await startJob(tic.id, {
      name: 'Office leases',
      kind: 'research',
      run: async (run) => {
        await new Promise<void>((resolve) => run.signal.addEventListener('abort', () => resolve()));
        return { state: 'done', summary: 'stopped' };
      },
    });
    expect(await performTicAction({ do: 'job.stop', tic: tic.id, id: job.id }, 'mac')).toEqual({ ok: true });
    // Let the stopped run finish its own save before the test ends, so nothing is written after the test's folder is gone.
    await waitForJobEnd(job.id);
    const after = (await listJobs(tic.id)).find((item) => item.id === job.id);
    expect(after?.state).toBe('stopped');
  });

  it('Continue refuses a job whose changes are not known, and says so', async () => {
    const tic = await firstTic();
    // A job saved as running that the restart found, and whose changes are not known.
    await mkdir(ticFolder(tic.id), { recursive: true });
    await writeFile(path.join(ticFolder(tic.id), 'jobs.json'), JSON.stringify({ jobs: [{ id: 'job_unsafe', name: 'Send invoices', kind: 'task', state: 'lost', progress: 'Sent three.', safe: false, startedAt: 1, updatedAt: 1, trail: [] }] }));
    const reply = await performTicAction({ do: 'job.continue', tic: tic.id, id: 'job_unsafe' }, 'mac');
    expect(reply).toMatchObject({ ok: false });
    expect(JSON.stringify(reply)).toContain('not known');
  });

  it('rejects a job action with an unknown field', () => {
    expect(TicActionSchema.safeParse({ do: 'job.stop', tic: 'tic_a', id: 'job_x', extra: 1 }).success).toBe(false);
    expect(TicActionSchema.safeParse({ do: 'job.stop', tic: 'tic_a', id: 'job_x' }).success).toBe(true);
  });
});
