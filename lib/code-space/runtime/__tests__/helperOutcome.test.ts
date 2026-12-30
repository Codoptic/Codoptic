import { describe, expect, it } from 'vitest';
import { isolatedNoBranchNote } from '../helperOutcome';

describe('what a helper in its own copy says when its edits were not saved on a branch', () => {
  it('says it made no edits when its copy has none', () => {
    expect(isolatedNoBranchNote([])).toBe('This helper worked in its own copy and made no edits.');
  });

  it('names the files it edited, and says they are not in the working tree, instead of saying nothing changed', () => {
    const note = isolatedNoBranchNote(['calc.js', 'test/calc.test.js']);
    expect(note).toMatch(/calc\.js/);
    expect(note).toMatch(/not saved on a branch/);
    expect(note).not.toMatch(/changed no files/);
  });
});
