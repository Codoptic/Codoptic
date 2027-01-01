/**
 * The verdict on two versions, and every sentence the person reads about it. One place for words.
 *
 * The decision is ONE exact test over the whole set, stratified by example (stats.ts: stratifiedTwoSided). Each example's
 * pooled passes are held fixed and the candidate's total is tested against its exact distribution. Nothing is pooled across
 * examples before the test, so one hard example cannot hide a change or fake one.
 *
 * Each example is also reported on its own, with a Fisher p-value adjusted across examples (Holm). That is information: which
 * examples changed most is shown first, and a clearly worse example is named even when the whole set is better.
 *
 * Looks: a comparison can be extended once more ("Run 5 more"). Each look uses ALPHA_PER_LOOK, so looking twice does not double
 * the chance of a false "better". Overall: "better" when the whole set is proven better; "worse" the reverse; else "can't tell".
 */
import { compareOutcomes, stratifiedTwoSided, wilsonInterval } from './stats';

export const ALPHA = 0.05;
/** Alpha at each look, for up to two looks. Two looks at 0.03 keep the chance of a false "better" near 5% overall (see the simulation test). */
export const ALPHA_PER_LOOK = 0.03;
export const MAX_LOOKS = 2;
/** Fewest runs on each side for a result to count as proven. */
export const PROVEN_MIN_RUNS = 4;

export interface ExampleRuns {
  id: string;
  label: string;
  /** Counted runs only: a pass (true) or a fail (false). Outages, stopped runs and unclear judgements are left out by the caller. */
  baseline: boolean[];
  candidate: boolean[];
  /** A judge model scored some of these runs. */
  judged: boolean;
}

export type ExampleStatus = 'better' | 'worse' | 'same' | 'not enough runs';

export interface ExampleVerdict {
  id: string;
  label: string;
  status: ExampleStatus;
  baselinePass: number;
  baselineRuns: number;
  candidatePass: number;
  candidateRuns: number;
  baselineRate: number | null;
  candidateRate: number | null;
  baselineInterval: [number, number] | null;
  candidateInterval: [number, number] | null;
  /** Holm-adjusted p-value for this example alone, used only for the per-example label. */
  p: number;
  /** The change in this example, candidate rate minus baseline rate; null when it cannot be measured. */
  change: number | null;
  judged: boolean;
}

export type Overall = 'better' | 'worse' | "can't tell" | 'same text' | 'not run';

export interface Verdict {
  overall: Overall;
  headline: string;
  examples: ExampleVerdict[];
  counts: { better: number; worse: number; same: number; notEnough: number };
  /** The whole-set p-value (two-sided, stratified exact), or 1 when it cannot be computed. */
  p: number;
  alpha: number;
  /** The plain-words line about what this set of examples can show, or null when it is enough. */
  coverage: string | null;
  /** The "Not proven" line, or null when the result is proven. */
  notProven: string | null;
  /** Whether another look is allowed: a "can't tell" can be extended once more. */
  canExtend: boolean;
}

/** Holm's step-down adjustment: the smallest family-wise level at which each p-value would be called. */
export function holm(pValues: number[]): number[] {
  const order = pValues.map((p, index) => ({ p, index })).sort((a, b) => a.p - b.p);
  const adjusted = new Array<number>(pValues.length).fill(1);
  let running = 0;
  order.forEach((entry, rank) => {
    running = Math.max(running, Math.min(1, (pValues.length - rank) * entry.p));
    adjusted[entry.index] = running;
  });
  return adjusted;
}

const pct = (rate: number | null) => (rate === null ? '—' : `${Math.round(rate * 100)}%`);

/** The counts and rates of one side, with its 95% interval, as the person reads them. */
export function rateLine(pass: number, runs: number): string {
  if (!runs) return 'no counted runs';
  const interval = wilsonInterval(pass, runs);
  const range = interval ? ` (95% range ${pct(interval[0])} to ${pct(interval[1])})` : '';
  return `${pass} of ${runs} passed, ${pct(pass / runs)}${range}`;
}

/** What a set can show, in plain words, before a run starts. Below three examples only a very large change can be seen. */
export function coverageWords(examples: number): string | null {
  if (examples >= 3) return null;
  return `Add examples: with ${examples}, only a very large change can be seen.`;
}

export function compareExamples(examples: ExampleRuns[], fingerprints?: { baseline: string; candidate: string }, alpha = ALPHA_PER_LOOK, looks = 1): Verdict {
  const counted = examples.reduce((sum, example) => sum + example.baseline.length + example.candidate.length, 0);
  const canExtend = looks < MAX_LOOKS;
  if (fingerprints && fingerprints.baseline === fingerprints.candidate) {
    return { overall: 'same text', headline: 'Same text: the two versions are identical, so there is nothing to compare.', examples: [], counts: { better: 0, worse: 0, same: 0, notEnough: 0 }, p: 1, alpha, coverage: null, notProven: null, canExtend: false };
  }
  if (!counted) {
    return { overall: 'not run', headline: 'Not run: no model answered, so nothing was counted.', examples: [], counts: { better: 0, worse: 0, same: 0, notEnough: examples.length }, p: 1, alpha, coverage: null, notProven: null, canExtend: false };
  }

  // Each example on its own, with Holm across examples: information for the person, not the decision.
  const perExample = examples.map((example) => (example.baseline.length && example.candidate.length ? compareOutcomes(example.baseline, example.candidate, alpha) : null));
  const withResult = perExample.filter((result) => result !== null);
  const adjusted = holm(withResult.map((result) => result!.p));
  const adjustedFor = new Map<number, number>();
  let cursor = 0;
  perExample.forEach((result, index) => { if (result) adjustedFor.set(index, adjusted[cursor++]!); });

  const rows: ExampleVerdict[] = examples.map((example, index) => {
    const result = perExample[index];
    const baselinePass = example.baseline.filter(Boolean).length;
    const candidatePass = example.candidate.filter(Boolean).length;
    const p = result ? adjustedFor.get(index) ?? 1 : 1;
    let status: ExampleStatus = 'not enough runs';
    if (result) {
      // "same" only when the pass rates are equal. A difference that is not proven yet is not the same: it is not enough runs.
      if (result.candidateRate === result.baselineRate) status = 'same';
      else if (p > alpha) status = 'not enough runs';
      else status = (result.candidateRate ?? 0) > (result.baselineRate ?? 0) ? 'better' : 'worse';
    }
    const baselineRate = example.baseline.length ? baselinePass / example.baseline.length : null;
    const candidateRate = example.candidate.length ? candidatePass / example.candidate.length : null;
    return {
      id: example.id,
      label: example.label,
      status,
      baselinePass,
      baselineRuns: example.baseline.length,
      candidatePass,
      candidateRuns: example.candidate.length,
      baselineRate,
      candidateRate,
      baselineInterval: wilsonInterval(baselinePass, example.baseline.length),
      candidateInterval: wilsonInterval(candidatePass, example.candidate.length),
      p,
      change: baselineRate !== null && candidateRate !== null ? candidateRate - baselineRate : null,
      judged: example.judged,
    };
  });

  // The decision: one stratified exact test over the whole set.
  const strata = examples.map((example) => ({ baselinePass: example.baseline.filter(Boolean).length, baselineRuns: example.baseline.length, candidatePass: example.candidate.filter(Boolean).length, candidateRuns: example.candidate.length }));
  const whole = stratifiedTwoSided(strata);
  const wholeSignificant = whole.p <= alpha && whole.observed !== whole.expected;
  const direction = whole.observed > whole.expected ? 'better' : 'worse';
  const overall: Overall = wholeSignificant ? direction : "can't tell";

  const counts = {
    better: rows.filter((row) => row.status === 'better').length,
    worse: rows.filter((row) => row.status === 'worse').length,
    same: rows.filter((row) => row.status === 'same').length,
    notEnough: rows.filter((row) => row.status === 'not enough runs').length,
  };
  const clearlyWorse = rows.filter((row) => row.status === 'worse').map((row) => row.label);
  const basePass = strata.reduce((sum, s) => sum + s.baselinePass, 0);
  const baseRuns = strata.reduce((sum, s) => sum + s.baselineRuns, 0);
  const candPass = strata.reduce((sum, s) => sum + s.candidatePass, 0);
  const candRuns = strata.reduce((sum, s) => sum + s.candidateRuns, 0);
  const tally = `${candPass} of ${candRuns} runs passed, ${basePass} of ${baseRuns} before.`;
  let headline: string;
  if (overall === 'better') headline = `Better: ${tally}`;
  else if (overall === 'worse') headline = `Worse: ${tally}`;
  else if (counts.better && counts.worse) headline = "Can't tell: it got better on some examples and worse on others.";
  else headline = "Can't tell: the whole set shows no difference that is proven.";
  if (overall === 'better' && clearlyWorse.length) headline += ` But ${clearlyWorse.length === 1 ? 'one example is' : `${clearlyWorse.length} examples are`} clearly worse: ${clearlyWorse.join('; ')}.`;
  if (overall === 'worse' && rows.some((row) => row.status === 'better')) headline += ` But some examples improved: ${rows.filter((row) => row.status === 'better').map((row) => row.label).join('; ')}.`;

  const reasons: string[] = [];
  const fewest = Math.min(...examples.flatMap((example) => [example.baseline.length, example.candidate.length]));
  if (fewest < PROVEN_MIN_RUNS) reasons.push(`fewer than ${PROVEN_MIN_RUNS} runs on one side`);
  if (examples.some((example) => example.judged)) reasons.push('a judge model scored some results');
  // The counts are said as they are: "each" only when both sides ran the same most times.
  const mostBefore = Math.max(...examples.map((example) => example.baseline.length));
  const mostAfter = Math.max(...examples.map((example) => example.candidate.length));
  const runWord = (count: number) => `${count} ${count === 1 ? 'run' : 'runs'}`;
  const countWords = mostBefore === mostAfter ? `${runWord(mostAfter)} each at most` : `${runWord(mostBefore)} before and ${runWord(mostAfter)} after at most`;
  const notProven = overall === "can't tell" || reasons.length
    ? `Not proven: ${countWords}${reasons.length ? `; ${reasons.join('; ')}` : ''}. A gap this size can be chance.`
    : null;
  return { overall, headline, examples: rows, counts, p: whole.p, alpha, coverage: coverageWords(examples.length), notProven, canExtend: canExtend && overall === "can't tell" };
}

/** The rows in the order a person should read them: the biggest change first, either way. */
export function changedFirst(rows: ExampleVerdict[]): ExampleVerdict[] {
  return [...rows].sort((a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0));
}
