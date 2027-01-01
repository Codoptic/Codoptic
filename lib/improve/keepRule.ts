/**
 * The keep rule for the improve-by-number loop. Pure, so it is tested and simulated without a project or a model.
 *
 * A change is kept only when its measured runs beat the best's runs in a one-sided rank test (Mann-Whitney) AND the median
 * gain is larger than the spread of the middle half of the runs (so noise cannot pass as a gain). The whole range was used at first: one
 * slow run on a busy computer then threw a real gain away (a real run, 2 Jan 2027: 13% better, p below 0.001, not kept). Simulated with
 * 15% slow runs, a real 20% gain was kept in 15% of rounds by the range and in 50% by the middle half, with under 1 in 100 loops of 30
 * rounds keeping a change that was no better. When every run on both sides gives the same
 * number, there is no noise to test against: any improvement is kept. When the runs do not yet decide, the verdict is "more":
 * the caller adds runs (up to its limit) and asks again. A change that is significantly worse is discarded at once.
 */

import { mannWhitneySmaller, median as statsMedian } from '../evals/stats';

export type Direction = 'lower' | 'higher';
export type KeepVerdict = 'keep' | 'discard' | 'more';

export interface KeepInput {
  /** Runs of the best version so far, measured in the same window as the trial. */
  best: number[];
  /** Runs of the change. */
  trial: number[];
  direction: Direction;
  /** One-sided significance level per look. Defaults to DEFAULT_ALPHA. */
  alpha?: number;
  /** When true, an undecided comparison is discarded instead of asking for more runs. */
  final?: boolean;
}

export interface KeepDecision {
  verdict: KeepVerdict;
  /** A sentence for the person, with the numbers that decided it. */
  reason: string;
  bestMedian: number;
  trialMedian: number;
  /** Absolute improvement; positive means the change is better. Same unit as the measure. */
  gain: number;
  /** gain divided by the best median, or null when the best median is zero. */
  gainPct: number | null;
  /** The larger of the two sides' middle halves (third quartile - first quartile). Zero when at least half the runs agree. */
  spread: number;
  /** One-sided p-value that the change is better (null when there was no test, e.g. identical numbers). */
  p: number | null;
}

/**
 * One-sided level per look, chosen by simulation over loops of 30 rounds with the middle-half spread above: at 0.001 about 2 loops in 100
 * kept a change that was no better, at 0.0003 under 1 in 100, steady or noisy. Seven runs a side can just reach it (p 0.00029), and a
 * clean split of 5 against 5 has p = 0.004, so a decision usually needs 10 runs a side.
 */
export const DEFAULT_ALPHA = 0.0003;

/** The median of a non-empty list (NaN for an empty one, as before). The one median lives in lib/evals/stats.ts. */
export function median(values: number[]): number {
  return statsMedian(values) ?? Number.NaN;
}

/** The one-sided rank test lives in lib/evals/stats.ts, shared with the evals. */
export { mannWhitneySmaller };

const rangeOf = (values: number[]) => Math.max(...values) - Math.min(...values);


/** The value a share of the way through the sorted runs, between two of them when it falls there. */
function quantile(values: number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * share;
  const low = Math.floor(at);
  const high = Math.min(low + 1, sorted.length - 1);
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (at - low);
}

const middleHalf = (values: number[]) => quantile(values, 0.75) - quantile(values, 0.25);

/** The keep decision for one trial against the best's runs. All numbers are in the measure's own unit. */
export function decideKeep(input: KeepInput): KeepDecision {
  const { best, trial, direction, final = false } = input;
  const alpha = input.alpha ?? DEFAULT_ALPHA;
  if (!best.length || !trial.length) throw new Error('decideKeep needs at least one run on each side');
  for (const v of [...best, ...trial]) if (!Number.isFinite(v)) throw new Error('decideKeep needs finite numbers');
  // Flip the sign for "higher is better" so that below is always better.
  const sign = direction === 'lower' ? 1 : -1;
  const b = best.map((v) => v * sign);
  const t = trial.map((v) => v * sign);
  const bestMedian = median(b) * sign;
  const trialMedian = median(t) * sign;
  const gain = (median(b) - median(t));
  const gainPct = bestMedian === 0 ? null : gain / Math.abs(bestMedian);
  const spread = Math.max(middleHalf(b), middleHalf(t));
  const steady = rangeOf(b) === 0 && rangeOf(t) === 0;
  const base = { bestMedian, trialMedian, gain, gainPct, spread };
  const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(3));

  // No noise on either side: each side gives one number on every run, so any improvement counts (bytes, a count).
  if (steady) {
    if (gain > 0) return { ...base, verdict: 'keep', p: null, reason: `Every run gave ${fmt(bestMedian)} before and ${fmt(trialMedian)} now.` };
    return { ...base, verdict: 'discard', p: null, reason: `Every run gave ${fmt(bestMedian)}. No change.` };
  }

  const p = mannWhitneySmaller(t, b);
  const pWorse = mannWhitneySmaller(b, t);
  const summary = `median ${fmt(trialMedian)} against ${fmt(bestMedian)}, ${trial.length} and ${best.length} runs, spread ${fmt(spread)}`;
  const chance = (value: number) => (value < 0.001 ? 'p below 0.001' : `p ${value.toFixed(3)}`);
  if (gain > spread && p <= alpha) return { ...base, verdict: 'keep', p, reason: `Better: ${summary}, ${chance(p)}.` };
  if (gain < 0 && pWorse <= alpha) return { ...base, verdict: 'discard', p, reason: `Worse: ${summary}, ${chance(pWorse)}.` };
  if (final) return { ...base, verdict: 'discard', p, reason: `Not proven better: ${summary}, ${chance(p)}.` };
  return { ...base, verdict: 'more', p, reason: `Not decided yet: ${summary}, ${chance(p)}. More runs needed.` };
}
