import { describe, expect, it } from 'vitest';
import { RegexLineMatcher } from '../tools/regexLineMatcher';

describe('RegexLineMatcher (audit SR-4)', () => {
  it('returns each matching line with the position of its first match', async () => {
    const matcher = new RegexLineMatcher('needle', 'i');
    try {
      const hits = await matcher.matchLines(['hay', 'a NEEDLE here', 'needle', 'none'], 5_000);
      expect(hits).toEqual([
        { index: 1, at: 2 },
        { index: 2, at: 0 },
      ]);
    } finally {
      matcher.dispose();
    }
  });

  it('stops a catastrophic pattern at the deadline instead of holding the thread', async () => {
    // (a|a)*c is exponential on a long run of "a" with no "c": a synchronous test would never return.
    const matcher = new RegexLineMatcher('(a|a)*c', '');
    const started = Date.now();
    try {
      const hits = await matcher.matchLines(['a'.repeat(4_000)], 300);
      expect(hits).toBeNull();
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      matcher.dispose();
    }
  });

  it('stops when the caller aborts', async () => {
    const matcher = new RegexLineMatcher('(a|a)*c', '');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    try {
      expect(await matcher.matchLines(['a'.repeat(4_000)], 5_000, controller.signal)).toBeNull();
    } finally {
      matcher.dispose();
    }
  });

  it('refuses to start when the budget is already spent', async () => {
    const matcher = new RegexLineMatcher('x', '');
    try {
      expect(await matcher.matchLines(['x'], 0)).toBeNull();
    } finally {
      matcher.dispose();
    }
  });
});
