import { describe, expect, it } from 'vitest';
import type { ImportAgentTotals, UsageDay } from '@/lib/analytics/types';
import { changeWords, importTotals, limitStatus, measureWords, resetWords, spendOf, weekChange } from '../figures';

function day(d: string, tokens: number, cached = 0, replies = 1): UsageDay {
  return { day: d, tokens, inputTokens: tokens, outputTokens: 0, cachedTokens: cached, usd: 0, replies, toolCalls: 0, runs: 0, byKind: {}, byModel: {}, byAgent: {} };
}
/** Fourteen days, the first seven at `before` and the last seven at `now`. */
function fortnight(before: number, now: number): UsageDay[] {
  return Array.from({ length: 14 }, (_, i) => day(`2026-12-${String(15 + i).padStart(2, '0')}`, i < 7 ? before : now));
}

describe('spend', () => {
  it('adds everything into the total, and keeps the cache reads on their own as part of it', () => {
    const s = spendOf([day('2026-12-01', 1000, 400, 2), day('2026-12-02', 500, 0, 1)]);
    expect(s).toEqual({ total: 1500, newTokens: 1100, cacheReads: 400, replies: 3 });
  });
});

describe('the week against the week before', () => {
  it('says the direction and the size in words', () => {
    const more = weekChange(fortnight(100, 150));
    expect(more.change).toEqual({ kind: 'more', percent: 50 });
    expect(changeWords(more.change)).toBe('50% more than the week before');
    const less = weekChange(fortnight(200, 150));
    expect(changeWords(less.change)).toBe('25% less than the week before');
    expect(changeWords(weekChange(fortnight(100, 100)).change)).toBe('The same as the week before');
  });

  it('handles a week with no use before, and no use at all', () => {
    expect(changeWords(weekChange(fortnight(0, 80)).change)).toBe('Use this week; none the week before');
    expect(changeWords(weekChange(fortnight(0, 0)).change)).toBe('No use these two weeks');
  });

  it('reads a short range as it is, with missing days counting as nothing', () => {
    const short = weekChange([day('2026-12-20', 300)]);
    expect(short.thisWeek.newTokens).toBe(300);
    expect(short.lastWeek.newTokens).toBe(0);
    expect(short.change.kind).toBe('new');
  });
});

describe('limits', () => {
  it('is room left below 80%, near from 80%, and reached at 100%', () => {
    expect(limitStatus(79, 100).word).toBe('Room left');
    expect(limitStatus(80, 100).word).toBe('Near limit');
    expect(limitStatus(99, 100).word).toBe('Near limit');
    expect(limitStatus(100, 100)).toMatchObject({ status: 'reached', word: 'Limit reached', percent: 100 });
    expect(limitStatus(250, 100).percent).toBe(250);
  });
});

describe('reset words', () => {
  const now = Date.parse('2026-12-28T10:00:00Z');
  it('counts down in minutes and hours, and gives the day after that', () => {
    expect(resetWords(now + 25 * 60_000, now)).toBe('Resets in 25 min');
    expect(resetWords(now + (2 * 60 + 10) * 60_000, now)).toBe('Resets in 2 h 10 min');
    expect(resetWords(now + 3 * 3600_000, now)).toBe('Resets in 3 h');
    expect(resetWords(now - 1, now)).toBe('Resets now');
    expect(resetWords(now + 3 * 24 * 3600_000, now)).toMatch(/^Resets /);
  });
});

describe('other agents', () => {
  const agent = (over: Partial<ImportAgentTotals>): ImportAgentTotals => ({ agent: 'claude-code', name: 'Claude Code', measure: 'tokens', tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, replies: 0, sessions: 0, activeDays: 0, models: [], projects: [], ...over });

  it('totals what each agent recorded, and counts a sessions-only agent as sessions', () => {
    const totals = importTotals([
      agent({ tokens: 1_000_000, cacheRead: 700_000, sessions: 4 }),
      agent({ agent: 'cursor', name: 'Cursor', measure: 'activity', tokens: 0, sessions: 9 }),
    ]);
    expect(totals).toEqual({ total: 1_000_000, newTokens: 300_000, cacheRead: 700_000, sessions: 13 });
  });

  it('says what each agent can report, in words', () => {
    expect(measureWords('tokens')).toBe('Reports tokens');
    expect(measureWords('activity')).toBe('Sessions and days only: no token counts');
    expect(measureWords('none', 'not_yet')).toBe('Not read yet');
    expect(measureWords('none', 'not_found')).toBe('No logs found on this Mac');
  });
});
