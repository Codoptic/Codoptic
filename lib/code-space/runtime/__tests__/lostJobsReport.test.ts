import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetBackgroundJobs, restoreBackgroundJobs, takeLostJobsReport } from '../backgroundJobs';

let stateDir = '';

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-lost-jobs-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', stateDir);
  resetBackgroundJobs();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(stateDir, { recursive: true, force: true });
});

describe('background jobs lost in a restart', () => {
  it('are reported to the model once, with the output saved before the restart', () => {
    mkdirSync(path.join(stateDir, 'jobs'), { recursive: true });
    writeFileSync(
      path.join(stateDir, 'jobs', 'background.json'),
      JSON.stringify([{ jobId: 'job:1', command: 'npm run dev', output: 'ready on port 3000\n', startedAt: 1, done: false }]),
    );
    restoreBackgroundJobs();
    const report = takeLostJobsReport();
    expect(report).toContain('npm run dev');
    expect(report).toContain('ready on port 3000');
    expect(report).toMatch(/lost/);
    expect(takeLostJobsReport()).toBeNull();
  });

  it('say nothing when no job was lost', () => {
    expect(takeLostJobsReport()).toBeNull();
  });
});
