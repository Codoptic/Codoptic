import { describe, expect, it } from 'vitest';
import { RepeatGuard, hungBlockedMessage } from '../repeatGuard';

// A goal spent 92 minutes of its four hours starting one hanging test, stopping it and starting it again, 63 times over.
// Each run moved to a background job with a new id, so no two calls or results were ever the same text.

const TEST = 'node --test test/api.test.js 2>&1 | head -180';
let jobs = 0;

function run(guard: RepeatGuard, command = TEST) {
  if (guard.check('run_command', { command }) === 'block') return { verdict: 'block', jobId: '' };
  const jobId = `job:17987565${String((jobs += 1)).padStart(5, '0')}:x${jobs}`;
  const output = `${command}\nStill running after 45.${jobs % 10}s, so it moved to background job ${jobId} and was not stopped. Its output so far:\n(no output yet)\nRead the rest with job_output {"jobId":"${jobId}","wait":true}`;
  return { verdict: guard.record('run_command', { command }, output, true), jobId };
}
const stop = (guard: RepeatGuard, jobId: string) => guard.record('job_kill', { jobId }, `Stopping job ${jobId} (SIGTERM, then SIGKILL after 3s).`, true);

describe('repeat guard: a command that hangs, is stopped and is run again', () => {
  it('warns on the second hang and refuses the fourth run', () => {
    const guard = new RepeatGuard();
    const verdicts: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const { verdict, jobId } = run(guard);
      verdicts.push(verdict);
      if (jobId) stop(guard, jobId);
    }
    expect(verdicts).toEqual(['ok', 'warn-hung', 'ok', 'block']);
    expect(guard.blockedHung).toBe(true);
    expect(hungBlockedMessage()).toContain('no file has changed since');
  });

  it('ends as stuck when the refused command is sent again and again', () => {
    const guard = new RepeatGuard();
    for (let index = 0; index < 6; index += 1) {
      const { jobId } = run(guard);
      if (jobId) stop(guard, jobId);
    }
    expect(guard.stuck).toBe(true);
  });

  it('looking at the job or reading files in between does not hide it', () => {
    const guard = new RepeatGuard();
    let last = '';
    for (let index = 0; index < 4; index += 1) {
      const { verdict, jobId } = run(guard);
      last = verdict;
      if (!jobId) break;
      guard.record('job_output', { jobId, wait: true }, `Job ${jobId} running: [waited ${index}s]`, false);
      stop(guard, jobId);
      guard.record('read_file', { path: 'index.js' }, `part ${index}`, false);
      guard.record('run_command', { command: 'cat test/api.test.js' }, `text ${index}`, true);
    }
    expect(last).toBe('block');
  });

  it('an edit, or a command that may write, starts the count again', () => {
    for (const change of [
      (guard: RepeatGuard, index: number) => guard.record('edit_file', { path: 'test/api.test.js' }, `edited ${index}`, true),
      (guard: RepeatGuard, index: number) => guard.record('run_command', { command: `sed -i '' s/a/b${index}/ test/api.test.js` }, '', true),
    ]) {
      const guard = new RepeatGuard();
      for (let index = 0; index < 8; index += 1) {
        const { verdict, jobId } = run(guard);
        expect(verdict).toBe('ok');
        stop(guard, jobId);
        change(guard, index);
      }
    }
  });

  it('a long command that is left to finish is never counted', () => {
    const guard = new RepeatGuard();
    for (let index = 0; index < 8; index += 1) {
      const { verdict, jobId } = run(guard);
      expect(verdict).toBe('ok');
      guard.record('job_output', { jobId, wait: true }, `Job ${jobId} finished (exit 0) after ${index} s`, false);
    }
  });

  it('a stop that did not stop it, and another command that hangs, are not counted', () => {
    const guard = new RepeatGuard();
    for (let index = 0; index < 6; index += 1) {
      const { verdict, jobId } = run(guard, index % 2 ? TEST : 'npm run dev');
      expect(verdict).toBe('ok');
      guard.record('job_kill', { jobId }, index % 2 ? `Job ${jobId} already finished.` : `Stopping job ${jobId} (SIGTERM, then SIGKILL after 3s).`, true);
    }
  });
});
