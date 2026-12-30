import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getBackgroundJob, resetBackgroundJobs, restoreBackgroundJobs } from '../backgroundJobs';

// A record written by a server that has since died. Its server pid may have been reused by another live program: that
// program must not keep the dead server's job from being recovered (the job is marked lost, as after any restart).
// The parent process is alive and is not this one, so it stands in for the reused pid.

let stateDir: string;
const before = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'jobs-recycled-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  resetBackgroundJobs();
});

afterEach(async () => {
  if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = before;
  resetBackgroundJobs();
  await rm(stateDir, { recursive: true, force: true });
});

async function writeRecord(record: Record<string, unknown>): Promise<void> {
  await mkdir(path.join(stateDir, 'jobs'), { recursive: true });
  await writeFile(path.join(stateDir, 'jobs', 'background.json'), JSON.stringify([record]));
}

const base = { jobId: 'job-from-dead-server', command: 'npm run dev', startedAt: 1, output: 'ready\n', done: false };

describe('a background job whose server pid was reused', () => {
  it.skipIf(process.platform === 'win32')('is recovered as lost when the live process is not the server that started it', async () => {
    await writeRecord({ ...base, serverPid: process.ppid, serverStarted: 'Mon Jan  1 00:00:00 2001' });
    restoreBackgroundJobs();
    const job = getBackgroundJob('job-from-dead-server');
    expect(job?.lost).toBe(true);
    expect(job?.done).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('is still left to the server that is alive and started it', async () => {
    const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.ppid)], { env: { ...process.env, LC_ALL: 'C' } }).toString().trim();
    await writeRecord({ ...base, serverPid: process.ppid, serverStarted: started });
    restoreBackgroundJobs();
    expect(getBackgroundJob('job-from-dead-server')).toBeUndefined();
    const file = JSON.parse(await readFile(path.join(stateDir, 'jobs', 'background.json'), 'utf8')) as Array<{ jobId: string }>;
    expect(file.map((record) => record.jobId)).toContain('job-from-dead-server');
  });
});
