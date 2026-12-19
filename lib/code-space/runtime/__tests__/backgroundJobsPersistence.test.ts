import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import {
  appendJobOutput,
  completeJob,
  getBackgroundJob,
  resetBackgroundJobs,
  restoreBackgroundJobs,
  startBackgroundJob,
} from '../backgroundJobs';

// Long-horizon audit, group E (E2): a background job's record is kept on disk. After a restart, a job that had finished
// keeps its output; a job still running has no process to re-attach to, so it is marked lost and says so.

let stateDir: string;
const before = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'jobs-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  resetBackgroundJobs();
});

afterEach(async () => {
  if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = before;
  resetBackgroundJobs();
  await rm(stateDir, { recursive: true, force: true });
});

describe('background job records survive a restart (audit E2)', () => {
  it('keeps a finished job with its output tail', () => {
    const job = startBackgroundJob('npm run build');
    appendJobOutput(job.jobId, 'built ok\n');
    completeJob(job.jobId);
    resetBackgroundJobs();
    restoreBackgroundJobs();
    const restoredJob = getBackgroundJob(job.jobId);
    expect(restoredJob?.done).toBe(true);
    expect(restoredJob?.lost).toBeFalsy();
    expect(restoredJob?.output).toContain('built ok');
  });

  it('marks a job still running at the restart as lost, and says so in its output', () => {
    const job = startBackgroundJob('npm run dev');
    appendJobOutput(job.jobId, 'ready on 3000\n');
    resetBackgroundJobs(); // the process ends: its child is not re-attached
    restoreBackgroundJobs();
    const restoredJob = getBackgroundJob(job.jobId);
    expect(restoredJob?.done).toBe(true);
    expect(restoredJob?.lost).toBe(true);
    expect(restoredJob?.output).toMatch(/lost: the server restarted/);
  });

  it('tells the agent a lost job was lost, not that it exited with an unknown code', async () => {
    const job = startBackgroundJob('npm run dev');
    resetBackgroundJobs();
    restoreBackgroundJobs();
    const ctx = {
      root: stateDir, runId: 'run-now', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(),
      checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const out = await new ToolExecutor().execute({ id: 'j1', name: 'job_output', input: { jobId: job.jobId } }, ctx);
    expect(out.content).toMatch(/lost/);
    expect(out.content).not.toMatch(/exit code unknown/);
  });
});
