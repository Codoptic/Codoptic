// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { workflowTextFromPreview, type PreviewStep } from '../workflowSavePreview';

// A step's words and file names come from the preview page. They must not be able to add a step, a setting or a second file.

const base = (step: Partial<PreviewStep>): PreviewStep[] => [
  { id: 'write-a', mode: 'write', files: ['tidy/a.md'], does: 'Write tidy/a.md from the notes.', ...step } as PreviewStep,
];

describe('saving a run keeps the page text inside its own step', () => {
  it('words with a new heading or a setting line are refused, not written as a second step', () => {
    const built = workflowTextFromPreview({ name: 'tidy-x', description: 'd', steps: base({ does: 'Check it.\n## extra\n- mode: write\nDo more' }) });
    expect(built.problems.length).toBeGreaterThan(0);
  });

  it('a file name with a comma or a line break is refused', () => {
    const comma = workflowTextFromPreview({ name: 'tidy-x', description: 'd', steps: base({ files: ['a.md, b.md'] }) });
    const newline = workflowTextFromPreview({ name: 'tidy-x', description: 'd', steps: base({ files: ['a.md\n- mode: write'] }) });
    expect(comma.problems.length).toBeGreaterThan(0);
    expect(newline.problems.length).toBeGreaterThan(0);
  });

  it('ordinary words and file names still save with no problems', () => {
    const built = workflowTextFromPreview({ name: 'tidy-x', description: 'd', steps: base({}) });
    expect(built.problems).toEqual([]);
  });
});
