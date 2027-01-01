import { describe, expect, it } from 'vitest';
import { RepeatGuard } from '../repeatGuard';
import { commandShape } from '../helperProgress';

// A hung command asked again in other words ("| head", a stderr redirect) is the same attempt. A normal streak keeps the full command.
const API = 'node --test test/api.test.js';
let jobs = 0;

function hangs(guard: RepeatGuard, command: string): { verdict: string; jobId: string } {
  if (guard.check('run_command', { command }) === 'block') return { verdict: 'block', jobId: '' };
  jobs += 1;
  const jobId = `job:shape${jobs}`;
  const output = `${command}\nStill running after 45.0s, so it moved to background job ${jobId} and was not stopped. Its output so far:\n(no output yet)`;
  return { verdict: guard.record('run_command', { command }, output, true), jobId };
}
const stop = (guard: RepeatGuard, jobId: string) => guard.record('job_kill', { jobId }, `Stopping job ${jobId} (SIGTERM, then SIGKILL after 3s).`, true);

describe('a hung command asked again in other words', () => {
  it('is refused when asked again with a pipe to head', () => {
    const guard = new RepeatGuard();
    const verdicts: string[] = [];
    for (const command of [API, API, `${API} 2>&1 | head -180`, `${API} 2>&1 | head -180`]) {
      const { verdict, jobId } = hangs(guard, command);
      verdicts.push(verdict);
      if (jobId) stop(guard, jobId);
    }
    expect(verdicts).toEqual(['ok', 'warn-hung', 'ok', 'block']);
  });

  it('is not refused for a different test file', () => {
    const guard = new RepeatGuard();
    for (const command of [API, API]) {
      const { jobId } = hangs(guard, command);
      if (jobId) stop(guard, jobId);
    }
    const other = hangs(guard, 'node --test test/other.test.js 2>&1 | head -180');
    expect(other.verdict).not.toBe('block');
  });

  it('shapes a command the same way the helper does: pipes, stderr and reporter flags set aside', () => {
    expect(commandShape(`${API} 2>&1 | head -180`)).toBe(API);
    expect(commandShape(`${API} | tail -40`)).toBe(API);
    expect(commandShape('node --test t1.js')).not.toBe(commandShape('node --test t2.js'));
  });
});

describe('normal reads with head and tail are not one repeat', () => {
  it('two reads of the same command through head and through tail are both ok', () => {
    const guard = new RepeatGuard();
    const head = 'cat big.log | head -5';
    const tail = 'cat big.log | tail -5';
    expect(guard.check('run_command', { command: head })).toBe('ok');
    expect(guard.record('run_command', { command: head }, 'line 1\nline 2', false)).toBe('ok');
    expect(guard.check('run_command', { command: tail })).toBe('ok');
    expect(guard.record('run_command', { command: tail }, 'line 9\nline 10', false)).toBe('ok');
  });
});
