/**
 * A time budget for one read or edit of a file from a stranger. The parsers check it as they go, so a hostile part can
 * use up its budget but not the server's thread. Async-local, so two reads at once keep their own budgets.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export class BudgetError extends Error {}

const store = new AsyncLocalStorage<{ deadline: number }>();

export function withTimeBudget<T>(ms: number, work: () => T): T {
  return store.run({ deadline: Date.now() + ms }, work);
}

/** Throws BudgetError once the budget of the current read has run out. Free when no budget is set. */
export function checkTimeBudget(): void {
  const current = store.getStore();
  if (current && Date.now() > current.deadline) throw new BudgetError('this read took too long and was stopped');
}
