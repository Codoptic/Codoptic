// @vitest-environment node
/**
 * A real goal on a real free model, in a temporary state folder. Opt-in: skipped unless TIC_LIVE=1 is set, because it
 * spends model calls. It writes a file in Tic's folder, reads it back, and checks the job ends done.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe.skipIf(!process.env.TIC_LIVE)('live goal on a free model', () => {
  it('writes a file and reads it back, then ends', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tic-live-'));
    process.env.CODOPTIC_STATE_DIR = dir;
    process.env.CODOPTIC_TIC_FILES = path.join(dir, 'Tic');
    const { firstTic, readThread } = await import('../store');
    const { startGoal } = await import('../service');
    const { listJobs } = await import('../jobs');
    const tic = await firstTic();
    const started = Date.now();
    await startGoal(tic.id, 'you have written a file called plants.md in your folder with five herbs that grow in shade, and read it back');
    let job = (await listJobs(tic.id)).at(-1)!;
    while (['running', 'queued', 'waiting'].includes(String(job.state)) && Date.now() - started < 280_000) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      job = (await listJobs(tic.id)).at(-1)!;
    }
    console.log('JOB', Date.now() - started, JSON.stringify(job).slice(0, 1200));
    for (const entry of await readThread(tic.id)) console.log('ENTRY', entry.role, entry.toolName ?? '', entry.failed ? 'FAILED' : '', JSON.stringify(entry.text).slice(0, 400));
    expect(job.state).toBe('done');
  }, 300_000);
});
