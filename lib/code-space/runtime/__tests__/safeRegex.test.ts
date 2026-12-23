import { describe, expect, it } from 'vitest';
import { safeTest } from '../safeRegex';

describe('safeTest', () => {
  it('matches a valid pattern', () => {
    expect(safeTest('ready on port \\d+', 'i', 'Ready on port 3000')).toBe(true);
  });

  it('reads an invalid pattern as plain text', () => {
    expect(safeTest('listening (', '', 'listening (ipv4)')).toBe(true);
    expect(safeTest('listening (', '', 'nothing')).toBe(false);
  });

  it('gives up on a pattern that backtracks without end', () => {
    const started = Date.now();
    expect(safeTest('(a+)+$', '', `${'a'.repeat(40)}!`)).toBe(false);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
