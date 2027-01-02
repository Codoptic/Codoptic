import { describe, expect, it } from 'vitest';
import { couldSettle } from '../questionCheck';

// A question is turned back once to be checked against the person's message. For a request that cannot answer it, that only made the
// agent drop the question and build one guess (comparison of 2 January 2027, ambiguous-ask).

const ask = (...labels: string[]) => ({ questions: [{ question: 'Which one?', options: labels.map((label) => ({ label, description: 'x' })) }] });
const WHERE = ask('Cache getWeather', 'Cache findOrders', 'Cache renderPage');

describe('whether the request could already settle the question', () => {
  it.each(['Add caching.', 'make it faster', 'Cache the slow function'])('nothing in it answers: %s', (request) => {
    expect(couldSettle(request, WHERE)).toBe(false);
  });

  it.each(['Cache getWeather', 'Add caching to findOrders()'])('it names one of the options: %s', (request) => {
    expect(couldSettle(request, WHERE)).toBe(true);
  });

  it('a short request that names the store settles which store, and not which function', () => {
    expect(couldSettle('Cache it in Redis, not in memory.', ask('In memory', 'Redis'))).toBe(true);
    expect(couldSettle('Cache it in Redis, not in memory.', WHERE)).toBe(false);
    expect(couldSettle('Export as CSV', ask('CSV', 'JSON'))).toBe(true);
  });

  it.each([
    'Add caching. Do not ask me anything.',
    "Add caching, don't ask",
    'Add caching without asking',
    'Add caching, no questions',
    'Add caching, you decide',
    'Never check with me. Add caching.',
  ])('it says not to ask: %s', (request) => {
    expect(couldSettle(request, WHERE)).toBe(true);
  });

  it('a request with detail may, also in a language without spaces', () => {
    expect(couldSettle('Keep the weather for ten minutes, one entry for each city, and add a node:test file for it.', WHERE)).toBe(true);
    expect(couldSettle('\u7f13'.repeat(120), WHERE)).toBe(true);
  });

  it('reads questions sent as text, and leaves alone what it cannot read', () => {
    expect(couldSettle('Cache getWeather', { questions: JSON.stringify(WHERE.questions) })).toBe(true);
    expect(couldSettle('Cache getWeather', { questions: '[{broken' })).toBe(false);
    expect(couldSettle('Cache getWeather', { questions: [null, { options: 'x' }, { choices: ['a', 'b'] }] })).toBe(false);
    expect(couldSettle('Cache getWeather', null)).toBe(false);
  });
});
