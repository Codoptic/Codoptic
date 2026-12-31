import { describe, expect, it } from 'vitest';
import { appendLine, balance, canSpend, money } from '../ledger';
import type { LedgerLine } from '../types';

const budget = (cents: number): LedgerLine => ({ at: 1, kind: 'budget', cents });

describe('ledger', () => {
  it('shows nothing left when the budget is zero, and refuses any cost with a plain line', () => {
    const lines = [budget(0)];
    expect(balance(lines)).toMatchObject({ budget: 0, committed: 0, left: 0 });
    expect(canSpend(lines, 5)).toEqual({ ok: false, reason: 'Nothing paid is allowed: the budget is $0.00. Set a budget on the screen first.' });
  });

  it('adds up approvals, spending and releases, and refuses what would go over the budget', () => {
    let lines: LedgerLine[] = [budget(1000)];
    lines = appendLine(lines, { at: 2, kind: 'approved', quote: 'q1', cents: 400, shots: ['s1'] });
    lines = appendLine(lines, { at: 3, kind: 'spent', quote: 'q1', shot: 's1', cents: 150, provider: 'x', jobId: 'j1' });
    expect(balance(lines)).toMatchObject({ budget: 1000, committed: 550, left: 450 });
    expect(canSpend(lines, 450)).toEqual({ ok: true });
    expect(canSpend(lines, 451)).toEqual({
      ok: false,
      reason: 'This would cost $4.51; only $4.50 is left in the budget. Raise the budget on the screen or pick a cheaper route.',
    });
    lines = appendLine(lines, { at: 4, kind: 'released', quote: 'q1', cents: 400, why: 'cancelled' });
    expect(balance(lines).left).toBe(850);
  });

  it('is append-only: adding a line never changes the list it came from', () => {
    const before: LedgerLine[] = [budget(100)];
    const after = appendLine(before, { at: 2, kind: 'budget', cents: 200 });
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(2);
    expect(balance(after).budget).toBe(200);
  });

  it('refuses a negative or fractional amount', () => {
    expect(canSpend([budget(100)], -1)).toEqual({ ok: false, reason: 'An amount must be a whole number of cents, zero or more.' });
    expect(canSpend([budget(100)], 1.5)).toEqual({ ok: false, reason: 'An amount must be a whole number of cents, zero or more.' });
    expect(money(1234)).toBe('$12.34');
  });
});
