import { usdFor } from '@/lib/analytics/budgets';
import { isPaidByKey } from '@/lib/analytics/ledger';
import { loadStore } from '../../evals/store';

/**
 * E1 point 2: what one run costs, from the tokens the kept runs of this item really used, at the person's own price for the
 * model (budgets.ts priceOf). Nothing is guessed: with no kept run that reported tokens, or no price, there is no figure and the
 * panel says the price is not known yet. A free or local model has no price, so none is given.
 */
export interface CompareEstimate {
  /** True for a model the app does not price (a plan, a free router, a local model): no price line, and no yes is asked. */
  free: boolean;
  /** Kept runs of this item that reported their tokens. */
  keptRuns: number;
  /** Dollars for one run, at the average the kept runs used. Absent when no price or no kept run is known. */
  usdPerRun?: number;
}

export async function compareEstimate(item: string, providerId: string, model: string): Promise<CompareEstimate> {
  const free = !isPaidByKey(providerId);
  const store = await loadStore(`code-space:${item}`);
  const counted = store.records.filter((record) => record.tokens !== undefined);
  if (!counted.length) return { free, keptRuns: 0 };
  const input = counted.reduce((sum, record) => sum + (record.tokens?.input ?? 0), 0) / counted.length;
  const output = counted.reduce((sum, record) => sum + (record.tokens?.output ?? 0), 0) / counted.length;
  const usdPerRun = usdFor(providerId, model, input, output);
  return { free, keptRuns: counted.length, ...(usdPerRun === undefined ? {} : { usdPerRun }) };
}
