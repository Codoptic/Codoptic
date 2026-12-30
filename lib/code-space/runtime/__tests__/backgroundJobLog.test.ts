import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendJobOutput, completeJob, getBackgroundJob, resetBackgroundJobs, restoreBackgroundJobs, startBackgroundJob } from '../backgroundJobs';
import { jobLogPath } from '../backgroundJobLog';

// A job's output is saved to its own bounded log file, so the start of a long job survives a restart, not just its last few KB.

let stateDir: string;
const before = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'job-log-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  resetBackgroundJobs();
});

afterEach(async () => {
  if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = before;
  resetBackgroundJobs();
  await rm(stateDir, { recursive: true, force: true });
});

describe('background job output is saved to a bounded log', () => {
  it('keeps the start of a long finished job after a restart', async () => {
    const job = startBackgroundJob('make all');
    appendJobOutput(job.jobId, 'EARLY-MARK\n');
    appendJobOutput(job.jobId, 'x'.repeat(40_000));
    completeJob(job.jobId, { exitCode: 0 });
    resetBackgroundJobs();
    restoreBackgroundJobs();
    expect(getBackgroundJob(job.jobId)?.output).toContain('EARLY-MARK');
  });

  it('keeps the file to a bounded size however much a job prints', async () => {
    const job = startBackgroundJob('yes');
    for (let i = 0; i < 12; i += 1) appendJobOutput(job.jobId, 'y'.repeat(50_000));
    const size = (await stat(jobLogPath(job.jobId))).size;
    expect(size).toBeLessThanOrEqual(300_000);
  });

  it('does not write a secret into the saved log', async () => {
    const job = startBackgroundJob('env');
    appendJobOutput(job.jobId, 'key=AKIAIOSFODNN7EXAMPLE\n');
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(jobLogPath(job.jobId), 'utf8')).not.toContain('AKIAIOSFODNN7EXAMPLE');
  });
});
