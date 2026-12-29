import { describe, expect, it } from 'vitest';
import { FOLLOW_UP_MAX_CHARS, FOLLOW_UP_MAX_COUNT, sanitiseFollowUps } from '../followUps';

describe('sanitiseFollowUps', () => {
  it('returns nothing for a missing or wrong value, so weak models are not made to fail', () => {
    expect(sanitiseFollowUps(undefined)).toEqual([]);
    expect(sanitiseFollowUps('run the tests')).toEqual([]);
    expect(sanitiseFollowUps(null)).toEqual([]);
  });

  it('keeps at most three short one-line plain follow-ups, trimmed', () => {
    const out = sanitiseFollowUps(['  Run the tests  ', 'Show the diff', 'Add a test for the empty case', 'Fourth one']);
    expect(out).toEqual(['Run the tests', 'Show the diff', 'Add a test for the empty case']);
    expect(FOLLOW_UP_MAX_COUNT).toBe(3);
  });

  it('drops empty items, multi-line items and items over 80 characters', () => {
    const long = 'x'.repeat(FOLLOW_UP_MAX_CHARS + 1);
    expect(sanitiseFollowUps(['', '   ', 'line one\nline two', long, 'Keep this'])).toEqual(['Keep this']);
  });

  it('never keeps a slash command or anything that reads as an approval', () => {
    expect(sanitiseFollowUps(['/deploy now', 'Approve the delete', 'Allow it to push', 'Yes, go ahead and send it', 'Check the logs'])).toEqual(['Check the logs']);
  });
});
