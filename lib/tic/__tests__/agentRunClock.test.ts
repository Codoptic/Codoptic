import { describe, expect, it } from 'vitest';
import { inOccurrence } from '../agents/occurrence';
import { withRunClock } from '../agents/runClock';

const WHEN = Date.UTC(2026, 11, 30, 14, 54, 52); // 1:54 am on 31 December in Melbourne

describe('a scheduled run says when it is', () => {
  it('adds the run time from its occurrence, in the same words the chat uses', () => {
    const shown = new Date(WHEN).toLocaleString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    const words = inOccurrence(WHEN, () => withRunClock('Write one short memory note saying the current time.'));
    expect(words).toContain(`This run is at ${shown}.`);
    expect(words).toContain('Use this time, not a time you remember.');
    expect(words.startsWith('Write one short memory note')).toBe(true);
  });

  it('leaves the words alone outside a scheduled run', () => {
    expect(withRunClock('Ask me a question.')).toBe('Ask me a question.');
  });
});
