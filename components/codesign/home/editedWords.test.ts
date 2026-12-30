import { describe, expect, it } from 'vitest';
import { editedWords } from './homeModel';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();

describe('when a design was edited', () => {
  const now = at(2026, 12, 31, 15);

  it('says today for an edit on the same day, whatever the hour', () => {
    expect(editedWords(at(2026, 12, 31, 0), now)).toBe('edited today');
  });

  it('says yesterday for the day before, even late at night', () => {
    expect(editedWords(at(2026, 12, 30, 23), now)).toBe('edited yesterday');
  });

  it('counts days for the rest of the week', () => {
    expect(editedWords(at(2026, 12, 28), now)).toBe('edited 3 days ago');
    expect(editedWords(at(2026, 12, 25), now)).toBe('edited 6 days ago');
  });

  it('gives the date from a week back', () => {
    expect(editedWords(at(2026, 12, 24), now)).toBe(`edited ${new Date(at(2026, 12, 24)).toLocaleDateString('en-AU')}`);
  });
});
