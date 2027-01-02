import { describe, expect, it } from 'vitest';
import { failureLines, shownOfCheck } from '../checkOutput';
import { sameFailureAsBaseline } from '../validationBaseline';
import type { ValidationRunResult } from '../validationRunner';

const passes = (count: number, mark = '✔') => Array.from({ length: count }, (_, i) => `${mark} returns an error for case ${i} (0.1ms)`).join('\n');

describe('what is kept of a check that failed', () => {
  it('names the one failing test of a long node --test run, which prints it last', () => {
    const output = `${passes(1000)}\nℹ tests 1001\nℹ fail 1\n\n✖ failing tests:\n\ntest at test/prompt.test.js:156:5\n✖ builds the prompt (2.2ms)\n  AssertionError: The expression evaluated to a falsy value`;
    const shown = shownOfCheck(output, true, 'art-1');
    expect(shown.length).toBeLessThan(4_500);
    expect(shown).toMatch(/^Failed: builds the prompt\n/);
    expect(shown).toContain('test/prompt.test.js:156:5');
    expect(shown).toContain('AssertionError');
    expect(shown).toContain('read_artifact id=art-1');
    expect(shown).not.toContain('case 1 ');
  });

  it.each([
    ['vitest', '⎯⎯⎯ Failed Tests 1 ⎯⎯⎯\n\n FAIL  a.test.ts > adds\nAssertionError: expected 1 to be 2', 'expected 1 to be 2'],
    ['jest', '  ● adds\n\n    Expected: 2\n    Received: 1', 'Received: 1'],
    ['pytest', '=========== FAILURES ===========\n____ test_adds ____\nE   assert 1 == 2', 'assert 1 == 2'],
    ['mocha', '  1 failing\n\n  1) adds:\n     Error: one is not two', 'one is not two'],
    ['go', '--- FAIL: TestAdds (0.00s)\n    add_test.go:9: got 1, want 2', 'got 1, want 2'],
    ['cargo', "failures:\n\n---- adds stdout ----\nthread 'adds' panicked at src/lib.rs:9", 'panicked at src/lib.rs:9'],
    ['tsc', 'src/a.ts(3,7): error TS2322: Type string is not assignable to type number.', 'TS2322'],
  ])('keeps what %s says failed, with much before and after it', (_runner, failure, kept) => {
    const shown = shownOfCheck(`${passes(400)}\n${failure}\n${'note: something else\n'.repeat(600)}`, true);
    expect(shown).toContain(kept);
    expect(shown.length).toBeLessThan(4_500);
  });

  it('keeps the note that a suite hung, which comes last, after a log line that says error', () => {
    const shown = shownOfCheck(`${passes(300)}\nError: a log line of a test that passed\n${passes(300)}\n[Hung: printed nothing for 3 minutes. Still running when it was stopped: test/api.test.js.]`, true);
    expect(shown).toMatch(/Still running when it was stopped: test\/api\.test\.js\.\]$/);
  });

  it('shows the end when nothing says what failed, and keeps short output as it is', () => {
    expect(shownOfCheck(`${'working\n'.repeat(3_000)}stopped here`, true)).toMatch(/stopped here$/);
    expect(shownOfCheck('one line', true)).toBe('one line');
  });

  it('shows the counts at the end of a check that passed', () => {
    const shown = shownOfCheck(`${passes(500)}\nℹ pass 500\nℹ fail 0`, false);
    expect(shown).toMatch(/ℹ fail 0$/);
    expect(shown.length).toBeLessThan(1_400);
  });
});

describe('the lines that report a failure', () => {
  it('does not count a passed test whose name says error, and counts a failed one', () => {
    expect(failureLines('✔ throws an error (1ms)\nok 3 - fails on empty input').size).toBe(0);
    expect(failureLines('✖ adds (1ms)').size).toBe(1);
  });

  it('compares whole outputs: a new failure past the cut is not the old one', () => {
    const run = (names: string[]): ValidationRunResult => {
      const output = `✖ old (1ms)\n${passes(600)}\n${names.map((name) => `✖ ${name} (1ms)`).join('\n')}`;
      return { kind: 'test', command: 'npm test', status: 'failed', durationMs: 1, output: '✖ old (1ms)', failureKeys: Array.from(failureLines(output)) } as ValidationRunResult;
    };
    expect(sameFailureAsBaseline(run(['added']), run([]))).toBe(false);
    expect(sameFailureAsBaseline(run([]), run([]))).toBe(true);
  });
});
