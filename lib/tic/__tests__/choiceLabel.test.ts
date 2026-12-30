import { describe, expect, it } from 'vitest';
import { withoutChoiceLabel } from '@/lib/tic/loop';

describe('the label left above choices', () => {
  it('takes off a trailing "Offering choices:" line, which would show with nothing under it', () => {
    expect(withoutChoiceLabel('Which one?\n\nOffering choices:\n')).toBe('Which one?');
    expect(withoutChoiceLabel('Which one?\nOffering choices:')).toBe('Which one?');
  });

  it('keeps the question when there is no label', () => {
    expect(withoutChoiceLabel('Which one should I use?')).toBe('Which one should I use?');
  });

  it('does not touch a sentence that only mentions choices', () => {
    expect(withoutChoiceLabel('The choices are shown under your reply.')).toBe('The choices are shown under your reply.');
  });
});
