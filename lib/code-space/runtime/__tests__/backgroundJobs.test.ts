import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendJobOutput, completeJob, getBackgroundJob, matchNotifyPattern, resetBackgroundJobs, startBackgroundJob } from '../backgroundJobs';
import type { CodeAgentContext } from '../tools/context';
import { jobOutput } from '../tools/terminalTools';

beforeEach(() => resetBackgroundJobs());
afterEach(() => vi.useRealTimers());

describe('background jobs', () => {
  it('keeps only the last 64k of output', () => {
    const job = startBackgroundJob('npm run dev');
    appendJobOutput(job.jobId, 'a'.repeat(70_000));
    appendJobOutput(job.jobId, 'END');
    const out = getBackgroundJob(job.jobId)!.output;
    expect(out.length).toBe(64_000);
    expect(out.endsWith('END')).toBe(true);
  });

  it('ignores output for an unknown job and marks completion', () => {
    expect(appendJobOutput('nope', 'x')).toBeUndefined();
    expect(completeJob('nope')).toBeUndefined();
    const job = startBackgroundJob('x');
    expect(completeJob(job.jobId)?.done).toBe(true);
  });

  it('matches a notify pattern as a regex, falls back to substring for an invalid one, and never matches without a pattern', () => {
    expect(matchNotifyPattern('ready on http://localhost:3000', 'ready on http://localhost:\\d+')).toBe(true);
    expect(matchNotifyPattern('error: [boom', '[boom')).toBe(true);
    expect(matchNotifyPattern('anything', undefined)).toBe(false);
    expect(matchNotifyPattern('nothing here', 'ready')).toBe(false);
  });

  it('forgets finished jobs after an hour and caps how many finished jobs are kept; running jobs stay', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const running = startBackgroundJob('server');
    const old = startBackgroundJob('old');
    completeJob(old.jobId);
    vi.setSystemTime(Date.now() + 61 * 60 * 1000);
    startBackgroundJob('trigger prune');
    expect(getBackgroundJob(old.jobId)).toBeUndefined();
    expect(getBackgroundJob(running.jobId)).toBeDefined();

    const done: string[] = [];
    for (let i = 0; i < 60; i += 1) {
      const job = startBackgroundJob(`job ${i}`);
      completeJob(job.jobId);
      vi.setSystemTime(Date.now() + 1);
      done.push(job.jobId);
    }
    startBackgroundJob('trigger prune again');
    expect(getBackgroundJob(done[0]!)).toBeUndefined();
    expect(getBackgroundJob(done[59]!)).toBeDefined();
    expect(getBackgroundJob(running.jobId)).toBeDefined();
  });
});

it('says a quiet test run has probably hung, and only of a test run (goal-long2: 11 minutes of waiting on one)', async () => {
  const wait = async (command: string) => {
    const job = startBackgroundJob(command);
    const ctx = { runId: 'r' } as unknown as CodeAgentContext;
    return (await jobOutput({} as never, { id: 'j', name: 'job_output', input: { jobId: job.jobId, wait: true, timeoutMs: 1_000 } }, ctx)).content;
  };
  const [tests, server] = await Promise.all([wait('npm test 2>&1 | tail -60'), wait('npm run dev')]);
  expect(tests).toMatch(/shows nothing until the end.*never ends.*job_kill/);
  expect(server).toMatch(/still running, .* after it started\]/);
});
