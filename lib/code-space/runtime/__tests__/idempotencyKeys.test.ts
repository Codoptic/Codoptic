import { describe, expect, it } from 'vitest';
import { parseIdempotencyKey, RecentKeys } from '../idempotencyKeys';

// Double-submit guard for run submissions (tool-loop audit: no idempotency key on POST /agent).

describe('idempotency keys', () => {
  it('refuses a repeat of a key inside the window, and accepts it again after the window', () => {
    let clock = 0;
    const keys = new RecentKeys(1000, 10, () => clock);
    expect(keys.checkAndRecord('submit-0001')).toBe(false);
    clock = 500;
    expect(keys.checkAndRecord('submit-0001')).toBe(true);
    clock = 1500;
    expect(keys.checkAndRecord('submit-0001')).toBe(false);
  });

  it('still refuses a retry after a day offline, and forgets the key only after two days', () => {
    let clock = 0;
    const keys = new RecentKeys(undefined, undefined, () => clock);
    expect(keys.checkAndRecord('submit-0002')).toBe(false);
    clock = 25 * 3_600_000;
    expect(keys.checkAndRecord('submit-0002')).toBe(true);
    clock = 3 * 24 * 3_600_000;
    expect(keys.checkAndRecord('submit-0002')).toBe(false);
  });

  it('keeps its memory bounded', () => {
    const keys = new RecentKeys(60_000, 5, () => 0);
    for (let index = 0; index < 50; index += 1) keys.checkAndRecord(`submit-${index}-abcdef`);
    expect(keys.size()).toBeLessThanOrEqual(5);
  });

  it('accepts no key, a well-formed key, and refuses a malformed one', () => {
    expect(parseIdempotencyKey(null)).toEqual({ ok: true, key: null });
    expect(parseIdempotencyKey('abcdef-1234')).toEqual({ ok: true, key: 'abcdef-1234' });
    expect(parseIdempotencyKey('short')).toEqual({ ok: false });
    expect(parseIdempotencyKey('has space in it')).toEqual({ ok: false });
  });
});
