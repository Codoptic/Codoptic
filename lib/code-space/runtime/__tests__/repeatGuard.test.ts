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
