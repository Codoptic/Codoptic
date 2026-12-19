import { describe, expect, it } from 'vitest';
import { RepeatGuard } from '../repeatGuard';

// Long-horizon audit, group C (F10): a loop that alternates between two or three calls, with the same output each
// time, is not caught by a streak check. Output that changes must never count.

function step(guard: RepeatGuard, tool: string, input: unknown, output: string) {
  const before = guard.check(tool, input);
  if (before === 'block') return 'block';
  return guard.record(tool, input, output, false);
}

describe('repeat guard: alternating cycles', () => {
  it('warns on an A,B,A,B loop with unchanged output at the third repetition', () => {
    const guard = new RepeatGuard();
    const verdicts: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      verdicts.push(index % 2 === 0 ? step(guard, 'read_file', { path: 'a.ts' }, 'same a') : step(guard, 'search_text', { query: 'x' }, 'same b'));
    }
    expect(verdicts.filter((verdict) => verdict === 'warn')).toHaveLength(1);
    expect(verdicts[5]).toBe('warn');
  });

  it('blocks the call that would extend an A,B,A,B loop past five repetitions', () => {
    const guard = new RepeatGuard();
    let blocked = false;
    for (let index = 0; index < 12 && !blocked; index += 1) {
      const verdict = index % 2 === 0 ? step(guard, 'read_file', { path: 'a.ts' }, 'same a') : step(guard, 'search_text', { query: 'x' }, 'same b');
      if (verdict === 'block') blocked = true;
    }
    expect(blocked).toBe(true);
  });

  it('a three-call cycle with unchanged output is also caught', () => {
    const guard = new RepeatGuard();
    const calls = [
      ['read_file', { path: 'a.ts' }, 'A'],
      ['search_text', { query: 'x' }, 'B'],
      ['list_files', { path: '.' }, 'C'],
    ] as const;
    const verdicts: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      const [tool, input, output] = calls[index % 3]!;
      verdicts.push(step(guard, tool, input, output));
    }
    expect(verdicts).toContain('warn');
  });

  it('never counts a cycle whose output changes each time (polling a build)', () => {
    const guard = new RepeatGuard();
    const verdicts: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      const tool = index % 2 === 0 ? 'run_command' : 'read_file';
      const input = index % 2 === 0 ? { command: 'npm test' } : { path: 'log.txt' };
      verdicts.push(step(guard, tool, input, `output ${index}`));
    }
    expect(verdicts.every((verdict) => verdict === 'ok')).toBe(true);
  });

  it('a workspace change clears the cycle history', () => {
    const guard = new RepeatGuard();
    for (let index = 0; index < 4; index += 1) {
      step(guard, index % 2 === 0 ? 'read_file' : 'search_text', index % 2 === 0 ? { path: 'a.ts' } : { query: 'x' }, index % 2 === 0 ? 'a' : 'b');
    }
    guard.record('edit_file', { path: 'a.ts' }, 'ok', true);
    const verdicts: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      verdicts.push(step(guard, index % 2 === 0 ? 'read_file' : 'search_text', index % 2 === 0 ? { path: 'a.ts' } : { query: 'x' }, index % 2 === 0 ? 'a' : 'b'));
    }
    expect(verdicts.includes('warn')).toBe(false);
  });
});
