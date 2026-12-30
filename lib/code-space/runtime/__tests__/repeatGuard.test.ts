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

describe('commands that differ only in their numbers', () => {
  const script = (n: number) => ({ command: `cat > /tmp/regex${n}.js <<'E'\nconsole.log('a'.match(/b/))\nE\nnode /tmp/regex${n}.js`, description: `attempt ${n}` });
  /** Runs `count` commands through the guard, one after another, and returns what it said of each. */
  const run = (guard: RepeatGuard, count: number, input: (n: number) => object, output: (n: number) => string) =>
    Array.from({ length: count }, (_, index) => {
      const n = index + 1;
      if (guard.check('run_command', input(n)) === 'block') return 'block';
      return guard.record('run_command', input(n), output(n), true);
    });

  it('warns at the fifth and blocks the tenth when they give the same result', () => {
    const said = run(new RepeatGuard(), 12, script, (n) => `node /tmp/regex${n}.js · ${n * 7}ms\nnull`);
    expect(said.indexOf('warn-near')).toBe(4);
    expect(said.indexOf('block')).toBe(9);
    expect(said.filter((verdict) => verdict === 'warn-near')).toHaveLength(1);
  });

  it('reports the run as stuck when the model goes on', () => {
    const guard = new RepeatGuard();
    run(guard, 12, script, () => 'null');
    expect(guard.stuck).toBe(true);
  });

  it('lets through commands whose results differ, such as reading a file a page at a time', () => {
    const said = run(new RepeatGuard(), 30, (n) => ({ command: `sed -n '${n * 100},${n * 100 + 99}p' data.csv` }), (n) => `${n * 31},${n * 17}`);
    expect(said.every((verdict) => verdict === 'ok')).toBe(true);
  });

  it('starts again after a file is edited', () => {
    const guard = new RepeatGuard();
    expect(run(guard, 8, script, () => 'null')).not.toContain('block');
    guard.record('edit_file', { path: 'a.js' }, 'ok', true);
    expect(run(guard, 8, script, () => 'null')).not.toContain('block');
  });
});

describe('reading the same file again with the same result (tools-2)', () => {
  const dead = 'Error: offset is past the end of the file (3 lines).';

  it('warns and then blocks when only the offset changes and the result is the same dead end', () => {
    const guard = new RepeatGuard();
    const verdicts: string[] = [];
    let blockedAt = 0;
    for (let i = 0; i < 12; i += 1) {
      const input = { path: 'a.ts', offset: 100 + i, limit: 50 };
      if (guard.check('read_file', input) === 'block' && !blockedAt) blockedAt = i + 1;
      verdicts.push(guard.record('read_file', input, dead, false));
    }
    expect(verdicts[4]).toBe('warn-near');
    expect(blockedAt).toBe(10);
  });

  it('treats different spellings of one path as the same file', () => {
    const guard = new RepeatGuard();
    const spellings = ['a.ts', './a.ts', 'a.ts ', './a.ts', 'a.ts', './a.ts'];
    const verdicts = spellings.concat(spellings, ['a.ts']).map((path) => guard.record('read_file', { path }, dead, false));
    expect(verdicts).toContain('warn-near');
  });

  it('does not punish reading different parts of a large file, whose results differ', () => {
    const guard = new RepeatGuard();
    const verdicts = Array.from({ length: 40 }, (_, i) => {
      expect(guard.check('read_file', { path: 'big.csv', offset: i * 50 + 1, limit: 50 })).toBe('ok');
      return guard.record('read_file', { path: 'big.csv', offset: i * 50 + 1, limit: 50 }, `${i * 50 + 1}: row ${i}\n`, false);
    });
    expect(verdicts.every((verdict) => verdict === 'ok')).toBe(true);
  });

  it('starts counting again after a successful edit', () => {
    const guard = new RepeatGuard();
    for (let i = 0; i < 4; i += 1) guard.record('read_file', { path: 'a.ts', offset: 100 + i }, dead, false);
    guard.record('edit_file', { path: 'a.ts' }, 'ok', true);
    const after = Array.from({ length: 4 }, (_, i) => guard.record('read_file', { path: 'a.ts', offset: 200 + i }, dead, false));
    expect(after).not.toContain('warn-near');
    expect(after).not.toContain('block');
  });
});
