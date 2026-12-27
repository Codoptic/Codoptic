import { describe, expect, it } from 'vitest';
import { REPEAT_MAX_BLOCKS, RepeatGuard } from '../repeatGuard';

describe('RepeatGuard', () => {
  it('warns on the third identical call and blocks the fifth', () => {
    const guard = new RepeatGuard();
    const input = { path: 'a.ts' };
    const verdicts: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      expect(guard.check('read_file', input)).toBe('ok');
      verdicts.push(guard.record('read_file', input, 'same', false));
    }
    expect(verdicts).toEqual(['ok', 'ok', 'warn', 'ok']);
    expect(guard.check('read_file', input)).toBe('block');
  });

  it('ignores key order in the input', () => {
    expect(RepeatGuard.keyOf('t', { a: 1, b: 2 })).toBe(RepeatGuard.keyOf('t', { b: 2, a: 1 }));
  });

  it('does not count calls whose output changes (polling, re-running tests after a fix)', () => {
    const guard = new RepeatGuard();
    for (let i = 0; i < 10; i += 1) {
      expect(guard.check('run_command', { command: 'npm test' })).toBe('ok');
      guard.record('run_command', { command: 'npm test' }, `run ${i}`, false);
    }
  });

  it('resets after a successful workspace change', () => {
    const guard = new RepeatGuard();
    for (let i = 0; i < 4; i += 1) guard.record('read_file', { path: 'a.ts' }, 'same', false);
    guard.record('edit_file', { path: 'a.ts' }, 'ok', true);
    expect(guard.check('read_file', { path: 'a.ts' })).toBe('ok');
  });

  it('reports the run as stuck after repeated blocks', () => {
    const guard = new RepeatGuard();
    for (let i = 0; i < 4; i += 1) guard.record('grep', { q: 'x' }, 'none', false);
    for (let i = 0; i < REPEAT_MAX_BLOCKS; i += 1) guard.check('grep', { q: 'x' });
    expect(guard.stuck).toBe(true);
  });
});

describe('a command that changes nothing new each time', () => {
  const input = { command: "python3 fix.py | head" };
  // Live, 28 December 2026: one command ran about 90 times, its run time different and its output the same each time.
  const output = (ms: number) => `Exit code 0 · ${ms}ms\n$ python3 fix.py | head\nAssertionError: walk not found`;

  it('is blocked, though a command may change files and its run time differs', () => {
    const guard = new RepeatGuard();
    let blockedAt = 0;
    for (let call = 1; call <= 8 && !blockedAt; call += 1) {
      if (guard.check('run_command', input) === 'block') blockedAt = call;
      else guard.record('run_command', input, output(call === 1 ? 13 : 1_400 + call), true);
    }
    expect(blockedAt).toBe(5);
  });

  it('is blocked when two such commands only take turns', () => {
    const guard = new RepeatGuard();
    let blocked = false;
    for (let call = 0; call < 14 && !blocked; call += 1) {
      const command = { command: call % 2 ? 'cat log' : 'python3 fix.py' };
      blocked = guard.check('run_command', command) === 'block';
      if (!blocked) guard.record('run_command', command, call % 2 ? 'log' : output(call), true);
    }
    expect(blocked).toBe(true);
  });

  it('starts counting again when a change brings a different result', () => {
    const guard = new RepeatGuard();
    for (let call = 0; call < 8; call += 1) {
      expect(guard.check('run_command', input)).toBe('ok');
      guard.record('run_command', input, output(5), true);
      guard.record('edit_file', { path: 'a.ts', n: call }, `edited ${call}`, true);
    }
  });
});
