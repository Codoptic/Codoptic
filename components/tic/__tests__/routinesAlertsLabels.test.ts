import { describe, expect, it } from 'vitest';
import { CHANNEL_WORDS, failureWords } from '../labels';

describe('failure wording on a routine', () => {
  it('says nothing when nothing has failed', () => {
    expect(failureWords({ enabled: true, failures: 0, lastError: null })).toBeNull();
  });

  it('shows a running streak with its last reason', () => {
    expect(failureWords({ enabled: true, failures: 1, lastError: 'Down' })).toBe('Failed 1 time in a row. Last reason: Down');
    expect(failureWords({ enabled: true, failures: 2, lastError: null })).toBe('Failed 2 times in a row.');
  });

  it('says a routine turned off by its failures is off, and why', () => {
    expect(failureWords({ enabled: false, failures: 3, lastError: 'The mail app did not answer' })).toBe('Turned off after 3 failures in a row. Last reason: The mail app did not answer');
  });

  it('does not call a switched-off routine failed when its count is below the limit', () => {
    expect(failureWords({ enabled: false, failures: 1, lastError: 'Down' })).toBe('Failed 1 time in a row. Last reason: Down');
  });
});

describe('channel words', () => {
  it('names every channel in plain words', () => {
    expect(Object.values(CHANNEL_WORDS)).toEqual(['Every channel set up', 'App only', 'Phone', 'Telegram', 'Slack', 'WhatsApp', 'Email']);
  });
});
