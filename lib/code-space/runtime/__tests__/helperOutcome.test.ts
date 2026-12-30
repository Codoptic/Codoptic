import { describe, expect, it } from 'vitest';
import { isolatedNoBranchNote } from '../helperOutcome';

describe('what a helper in its own copy says when there was nothing new to save', () => {
  it('says it made no edits when its copy has none', () => {
    expect(isolatedNoBranchNote([])).toBe('This helper worked in its own copy and made no edits.');
  });

  it('names the files it edited, and says they ended up as they were', () => {
    const note = isolatedNoBranchNote(['calc.js', 'test/calc.test.js']);
    expect(note).toMatch(/calc\.js/);
    expect(note).toMatch(/ended up exactly as the copy started/);
    expect(note).not.toMatch(/changed no files/);
  });
});
