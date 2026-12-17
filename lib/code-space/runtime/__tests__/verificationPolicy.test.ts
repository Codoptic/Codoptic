import { describe, expect, it } from 'vitest';
import { onlyCommentsChanged, shouldRunVerificationHelpers, userOptedOutOfHelpers } from '../verificationPolicy';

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

  it('runs helpers for ordinary code changes', () => {
    expect(shouldRunVerificationHelpers('Fix the bug', [{ beforeContent: 'a()', afterContent: 'b()', deleted: false }])).toEqual({ run: true });
  });
});
