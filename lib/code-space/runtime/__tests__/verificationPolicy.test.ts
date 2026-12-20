import { describe, expect, it } from 'vitest';
import { onlyCommentsChanged, shouldRunVerificationHelpers, userOptedOutOfHelpers, wroteItsOwnTests } from '../verificationPolicy';

describe('verification helper policy', () => {
  it('recognises requests that opt out of helpers', () => {
    expect(userOptedOutOfHelpers('Rename a comment only. Do not spawn helpers.')).toBe(true);
    expect(userOptedOutOfHelpers("Fix it, don't use subagents")).toBe(true);
    expect(userOptedOutOfHelpers('Fix it without sub-agents')).toBe(true);
    expect(userOptedOutOfHelpers('Fix the oversell bug in src/inventory.mjs.')).toBe(false);
    expect(userOptedOutOfHelpers('Add helper functions for dates')).toBe(false);
  });

  it('detects comment-only changes', () => {
    const file = (beforeContent: string, afterContent: string) => ({ beforeContent, afterContent, deleted: false });
    expect(onlyCommentsChanged([file('// old note\nconst a = 1;\n', '// new note\nconst a = 1;\n')])).toBe(true);
    expect(onlyCommentsChanged([file('# a\nx = 1\n', '# b\n\nx = 1\n')])).toBe(true);
    expect(onlyCommentsChanged([file('const a = 1;\n', 'const a = 2;\n')])).toBe(false);
    expect(onlyCommentsChanged([])).toBe(false);
  });

  it('skips helpers for a small change, runs them for a large one or when a review is asked for', () => {
    const small = [{ beforeContent: 'a()', afterContent: 'b()', deleted: false }];
    expect(shouldRunVerificationHelpers('Fix the bug', small)).toEqual({ run: false, reason: 'small change (1 file(s), 2 changed line(s))' });
    expect(shouldRunVerificationHelpers('Fix the bug and review it', small)).toEqual({ run: true });
    const big = Array.from({ length: 160 }, (_, i) => `line ${i}`).join('\n');
    expect(shouldRunVerificationHelpers('Add the feature', [{ beforeContent: '', afterContent: big, deleted: false }])).toEqual({ run: true });
    const many = Array.from({ length: 4 }, () => small[0]!);
    expect(shouldRunVerificationHelpers('Rename it', many)).toEqual({ run: true });
  });

  it('knows the run wrote its own tests: a created test file, not an edit to an existing one (live probe P16: a second test author took 10 minutes after the CLI and its tests passed)', () => {
    const entry = (path: string, existedBefore: boolean, deleted = false) => ({ path, existedBefore, deleted });
    expect(wroteItsOwnTests([entry('todo.mjs', false), entry('test.mjs', false)])).toBe(true);
    expect(wroteItsOwnTests([entry('src/a.ts', false), entry('src/a.test.ts', false)])).toBe(true);
    expect(wroteItsOwnTests([entry('pkg/test_cli.py', false)])).toBe(true);
    expect(wroteItsOwnTests([entry('tests/cli.spec.js', false)])).toBe(true);
    expect(wroteItsOwnTests([entry('src/a.test.ts', true)])).toBe(false);
    expect(wroteItsOwnTests([entry('src/a.test.ts', false, true)])).toBe(false);
    expect(wroteItsOwnTests([entry('.agent/tests/run-1/test.mjs', false)])).toBe(false);
    expect(wroteItsOwnTests([entry('src/contest.ts', false), entry('src/latest.mjs', false)])).toBe(false);
    expect(wroteItsOwnTests([])).toBe(false);
  });
});
