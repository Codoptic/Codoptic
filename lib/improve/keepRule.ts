/**
 * The keep rule for the improve-by-number loop. Pure, so it is tested and simulated without a project or a model.
 *
 * A change is kept only when its measured runs beat the best's runs in a one-sided rank test (Mann-Whitney) AND the median
 * gain is larger than the spread of the runs (so noise cannot pass as a gain). When every run on both sides gives the same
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
  /** The larger of the two runs' ranges (max - min). */
  spread: number;
  /** One-sided p-value that the change is better (null when there was no test, e.g. identical numbers). */
  p: number | null;
}

/**
 * One-sided level per look. Chosen by scripts/improve/keep-sim.ts over 30-round runs: at 0.05 about 5% of runs with no real change
 * kept a wrong change (14% with noisy runs); at 0.001 it is 0% steady and 0.07% noisy. A clean split of 5 against 5 has
 * p = 0.004, so a decision needs 10 runs a side at this level.
 */
export const DEFAULT_ALPHA = 0.001;

/** The median of a non-empty list (NaN for an empty one, as before). The one median lives in lib/evals/stats.ts. */
export function median(values: number[]): number {
  return statsMedian(values) ?? Number.NaN;
}

/** The one-sided rank test lives in lib/evals/stats.ts, shared with the evals. */
export { mannWhitneySmaller };

const rangeOf = (values: number[]) => Math.max(...values) - Math.min(...values);


const rangeWidth = (values: number[]) => (values.length ? rangeOf(values) : 0);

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
  const spread = Math.max(rangeWidth(b), rangeWidth(t));
  const base = { bestMedian, trialMedian, gain, gainPct, spread };
  const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(3));

  // No noise on either side: each side gives one number on every run, so any improvement counts (bytes, a count).
  if (spread === 0) {
    if (gain > 0) return { ...base, verdict: 'keep', p: null, reason: `Every run gave ${fmt(bestMedian)} before and ${fmt(trialMedian)} now.` };
    return { ...base, verdict: 'discard', p: null, reason: `Every run gave ${fmt(bestMedian)}. No change.` };
  }

  const p = mannWhitneySmaller(t, b);
  const pWorse = mannWhitneySmaller(b, t);
  const summary = `median ${fmt(trialMedian)} against ${fmt(bestMedian)}, ${trial.length} and ${best.length} runs, spread ${fmt(spread)}`;
  if (gain > spread && p <= alpha) return { ...base, verdict: 'keep', p, reason: `Better: ${summary}, p ${p.toFixed(3)}.` };
  if (gain < 0 && pWorse <= alpha) return { ...base, verdict: 'discard', p, reason: `Worse: ${summary}, p ${pWorse.toFixed(3)}.` };
  if (final) return { ...base, verdict: 'discard', p, reason: `Not proven better: ${summary}, p ${p.toFixed(3)}.` };
  return { ...base, verdict: 'more', p, reason: `Not decided yet: ${summary}, p ${p.toFixed(3)}. More runs needed.` };
}
