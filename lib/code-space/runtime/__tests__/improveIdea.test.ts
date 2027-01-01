import { describe, expect, it } from 'vitest';
import { ideaFrom } from '../run/improveDriver';

// A round's idea is the loop's memory: it is shown in the table and told to later rounds as tried and ruled out.
describe('the idea a round is remembered by', () => {
  it('is the line that says what changed, not the opening words', () => {
    expect(ideaFrom([
      "I'll start by inspecting the repository's key files to understand what `npm run bench` measures.",
      'Tests pass. Change: countPairs in src/pairs.js counts with a Map.\nDone.',
      'Change: countPairs in src/pairs.js counts with a Map instead of comparing every pair.\nNot verified: nothing.',
    ])).toBe('countPairs in src/pairs.js counts with a Map instead of comparing every pair.');
  });

  it.each([
    ['**Change:** distinct uses a Set.', 'distinct uses a Set.'],
    ['- Change: sorted uses the built-in sort', 'sorted uses the built-in sort'],
  ])('reads it in the forms models write: %s', (message, idea) => {
    expect(ideaFrom(['Let me look.', message])).toBe(idea);
  });

  it('falls back to the last message, where a reply says what was done', () => {
    expect(ideaFrom(['I will measure first.', 'Replaced the bubble sort in src/pairs.js with the built-in sort.\nAll 3 tests pass.'])).toBe('Replaced the bubble sort in src/pairs.js with the built-in sort.');
    expect(ideaFrom(['Use a Set in distinct.', 'Not verified: the tests did not run.'])).toBe('Use a Set in distinct.');
    expect(ideaFrom([])).toBe('');
  });

  it('does not take ordinary words for the line: "changed" and "a change: small" are text', () => {
    expect(ideaFrom(['Changed: nothing yet', 'This is a change: small.'])).toBe('This is a change: small.');
  });

  it('cuts a long line at a word and says so', () => {
    const idea = ideaFrom([`Change: ${'countPairs '.repeat(30)}`]);
    expect(idea.length).toBeLessThanOrEqual(160);
    expect(idea.endsWith('countPairs…')).toBe(true);
  });
});
