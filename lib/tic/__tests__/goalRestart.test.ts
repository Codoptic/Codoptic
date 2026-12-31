// @vitest-environment node
/**
 * A goal that was cut off by a restart, or stopped and continued, keeps its one row in the job list: the row is started again,
 * and no second row is added. Its turn count goes on from the saved number.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listJobs, recoverJobs, startJob, waitForJobs } from '../jobs';
import { nextTurnNumber, resumeGoalState } from '../goal';

let state = '';
let previous: string | undefined;
const TIC = 'tic_goal_restart_test';

beforeEach(async () => {
  previous = process.env.CODOPTIC_STATE_DIR;
  state = await mkdtemp(path.join(os.tmpdir(), 'tic-goal-restart-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(async () => {
  await waitForJobs(TIC);
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('a goal keeps one row', () => {
  it('a lost goal started again with its own id is the same row, not a second one', async () => {
    // What a restart leaves behind: the goal's row is still running in the saved list, and no process is running it.
    const { mkdir, writeFile } = await import('node:fs/promises');
    const dir = path.join(state, 'tic', TIC);
    await mkdir(dir, { recursive: true });
    const row = {
      id: 'job_restart_goal', name: 'Holds ledgers not', kind: 'goal', state: 'running', progress: 'Turn 3: working.',
      startedAt: 1, updatedAt: 2, trail: [], safe: false, request: 'Keep working until trial/ledgers holds 120 ledgers.',
      goal: { condition: 'Keep working until trial/ledgers holds 120 ledgers.', turns: 3, startedAt: 1 },
    };
    await writeFile(path.join(dir, 'jobs.json'), JSON.stringify({ jobs: [row] }));
    const [lost] = await recoverJobs(TIC);
    expect(lost!.state).toBe('lost');

    const again = await startJob(TIC, {
      name: 'Holds ledgers not',
      kind: 'goal',
      safe: false,
      request: row.request,
      reuseId: row.id,
      run: async () => ({ state: 'done', summary: 'Met.' }),
    });
    await waitForJobs(TIC);
    const rows = await listJobs(TIC);
    expect(rows).toHaveLength(1);
    expect(again.id).toBe(row.id);
    expect(rows[0]!.state).toBe('done');
    expect(rows[0]!.pendingNotice).toBeFalsy();
  });
});

describe('the turn count goes on from the saved number', () => {
  it('a resumed goal names its next turn after the saved one, not turn 1', () => {
    expect(nextTurnNumber(undefined)).toBe(1);
    expect(nextTurnNumber(resumeGoalState({ condition: 'Keep working until done.', turns: 64, startedAt: 0 }))).toBe(65);
  });
});
