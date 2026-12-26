import { describe, expect, it } from 'vitest';
import { usageText } from '../RunScreen';

const base = { startedAt: 0, endedAt: 60_000, turns: 2, tokens: 4200 };

describe('the usage line on the run screen', () => {
  it('shows no cost when it is zero or not known', () => {
    expect(usageText({ ...base, usd: 0 }, 0)).not.toContain('$');
    expect(usageText(base, 0)).not.toContain('$');
    expect(usageText(base, 0)).toBe(usageText({ ...base, usd: undefined }, 0));
  });

  it('labels a cost as an estimate', () => {
    expect(usageText({ ...base, usd: 0.1234 }, 0)).toMatch(/tokens, about \$0\.\d+ \(estimate\)$/);
  });
});
