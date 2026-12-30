// @vitest-environment node
/**
 * A goal the person stopped can be continued from its saved state: the job card offers Continue, and Continue restarts the goal
 * from the last finished turn. Nothing is repeated by it on its own; the person asked.
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { continueJob, jobViews, registerRestart, type Job } from '../jobs';

const TIC = 'tic_goalcontinue_test';
let state = '';
let previous: string | undefined;

beforeEach(async () => {
  previous = process.env.CODOPTIC_STATE_DIR;
  state = await mkdtemp(path.join(os.tmpdir(), 'tic-goal-continue-'));
  process.env.CODOPTIC_STATE_DIR = state;
  await mkdir(path.join(state, 'tic', TIC), { recursive: true });
});
afterEach(() => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
});

const stoppedGoal: Job = {
  id: 'job_stopped_goal',
  name: 'Ledger',
  kind: 'goal',
  state: 'stopped',
  progress: 'Stopped by you.',
  startedAt: 1,
  updatedAt: 2,
  trail: [],
  safe: false,
  request: 'Keep working until trial/ledger.md is written.',
  goal: { condition: 'Keep working until trial/ledger.md is written.', turns: 3, startedAt: 1, ended: 'stopped' },
} as unknown as Job;

describe('a stopped goal can be continued', () => {
  it('the job card offers Continue for a stopped goal that has its saved state', async () => {
    await writeFile(path.join(state, 'tic', TIC, 'jobs.json'), JSON.stringify({ jobs: [stoppedGoal] }));
    const [view] = await jobViews(TIC);
    expect(view!.canContinue).toBe(true);
  });

  it('Continue restarts the goal from its saved state, and it is not refused for not being safe', async () => {
    const restarted: Job[] = [];
    registerRestart('goal', async (_ticId, job) => {
      restarted.push(job);
      return { id: 'job_new' } as never;
    });
    const result = await continueJob(TIC, stoppedGoal);
    expect(result).toEqual({ started: { id: 'job_new' } });
    expect(restarted).toHaveLength(1);
    expect(restarted[0]!.goal?.turns).toBe(3);
  });
});
