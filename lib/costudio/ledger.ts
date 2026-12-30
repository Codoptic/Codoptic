/**
 * The spending record, pure. Lines are only ever added (appendLine returns a new list). Money is in US cents. The left-over
 * amount is the budget less what is approved or spent, plus what was released. This version has no route or tool that spends:
 * canSpend exists so that a paid step, when one is added, can be refused here first.
 */
import type { LedgerLine } from './types';

export interface Balance {
  budget: number;
  committed: number;
  left: number;
}

export type Check = { ok: true } | { ok: false; reason: string };

export function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function balance(lines: readonly LedgerLine[]): Balance {
  let budget = 0;
  let committed = 0;
  for (const line of lines) {
    if (line.kind === 'budget') budget = line.cents;
    else if (line.kind === 'approved' || line.kind === 'spent') committed += line.cents;
    else committed -= line.cents;
  }
  return { budget, committed, left: budget - committed };
}

export function canSpend(lines: readonly LedgerLine[], cents: number): Check {
  if (!Number.isInteger(cents) || cents < 0) return { ok: false, reason: 'An amount must be a whole number of cents, zero or more.' };
  const { budget, left } = balance(lines);
  if (budget === 0 && cents > 0) return { ok: false, reason: 'Nothing paid is allowed: the budget is $0.00. Set a budget on the screen first.' };
  if (cents > left) {
    return { ok: false, reason: `This would cost ${money(cents)}; only ${money(Math.max(left, 0))} is left in the budget. Raise the budget on the screen or pick a cheaper route.` };
  }
  return { ok: true };
}

export function appendLine(lines: readonly LedgerLine[], line: LedgerLine): LedgerLine[] {
  return [...lines, line];
}
