import { describe, expect, it } from 'vitest';
import { isolatedNoBranchNote, withKeptWork } from '../helperOutcome';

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

describe('what a resumed step says when its files were kept from an earlier try', () => {
  it('does not say it made no edits when the step keeps its earlier work on a branch', () => {
    const summary = 'summary repaired\n\nThis helper worked in its own copy and made no edits.';
    const text = withKeptWork(summary, 'codoptic/helper-run1-0-abc', ['tidy/summary.md']);
    expect(text).not.toMatch(/made no edits/);
    expect(text).toMatch(/codoptic\/helper-run1-0-abc/);
    expect(text).toMatch(/tidy\/summary\.md/);
    expect(text.startsWith('summary repaired')).toBe(true);
  });

  it('also replaces the note for a copy that ended up as it started', () => {
    const summary = `done\n\n${isolatedNoBranchNote(['tidy/a.md'])}`;
    const text = withKeptWork(summary, 'codoptic/b', ['tidy/a.md']);
    expect(text).not.toMatch(/ended up exactly as the copy started/);
    expect(text).toMatch(/codoptic\/b/);
  });

  it('leaves a summary alone when there is no note to replace', () => {
    expect(withKeptWork('tidy/a.md written', 'codoptic/b', ['tidy/a.md'])).toBe('tidy/a.md written');
  });
});
