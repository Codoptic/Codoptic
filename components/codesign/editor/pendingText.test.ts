import { describe, expect, it } from 'vitest';
import { wordsToKeep } from './pendingText';

describe('wordsToKeep', () => {
  it('keeps words that were typed', () => {
    expect(wordsToKeep('Garden open day')).toBe('Garden open day');
    expect(wordsToKeep('TextGarden')).toBe('TextGarden');
  });

  it('drops a box with nothing typed, the stand-in left as it was, or only spaces', () => {
    expect(wordsToKeep('Text')).toBeNull();
    expect(wordsToKeep('   ')).toBeNull();
    expect(wordsToKeep('')).toBeNull();
    expect(wordsToKeep(null)).toBeNull();
  });
});
