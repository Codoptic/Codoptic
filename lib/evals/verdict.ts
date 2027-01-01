/**
 * The verdict on two versions, and every sentence the person reads about it. One place for words.
 *
 * Each example is compared on its own: the runs of one example on the two versions, never pooled with another example, so one
 * hard example cannot hide a change or fake one. Each example gets a two-sided Fisher exact p-value, and the p-values are
 * adjusted across the examples with Holm's step-down rule, so many examples do not raise the chance of a false "better".
 * Overall: "better" only when some example is proven better and none is proven worse; "worse" the reverse; otherwise "can't tell".
 */
import { compareOutcomes, wilsonInterval } from './stats';

export const ALPHA = 0.05;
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
  /** The Holm-adjusted p-value for this example, or 1 when it cannot be compared. */
  p: number;
  judged: boolean;
}

export type Overall = 'better' | 'worse' | "can't tell" | 'same text' | 'not run';

export interface Verdict {
  overall: Overall;
  headline: string;
  examples: ExampleVerdict[];
  counts: { better: number; worse: number; same: number; notEnough: number };
  /** The "Not proven" line, or null when the result is proven. */
  notProven: string | null;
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

export function compareExamples(examples: ExampleRuns[], fingerprints?: { baseline: string; candidate: string }): Verdict {
  const counted = examples.reduce((sum, example) => sum + example.baseline.length + example.candidate.length, 0);
  if (fingerprints && fingerprints.baseline === fingerprints.candidate) {
    return { overall: 'same text', headline: 'Same text: the two versions are identical, so there is nothing to compare.', examples: [], counts: { better: 0, worse: 0, same: 0, notEnough: 0 }, notProven: null };
  }
  if (!counted) {
    return { overall: 'not run', headline: 'Not run: no model answered, so nothing was counted.', examples: [], counts: { better: 0, worse: 0, same: 0, notEnough: examples.length }, notProven: null };
  }
  const compared = examples.map((example) => ({ example, result: example.baseline.length && example.candidate.length ? compareOutcomes(example.baseline, example.candidate, ALPHA) : null }));
  const withResult = compared.filter((item) => item.result !== null);
  const adjusted = holm(withResult.map((item) => item.result!.p));
  const adjustedFor = new Map(withResult.map((item, index) => [item.example.id, adjusted[index]!]));

  const rows: ExampleVerdict[] = compared.map(({ example, result }) => {
    const baselinePass = example.baseline.filter(Boolean).length;
    const candidatePass = example.candidate.filter(Boolean).length;
    const p = result ? adjustedFor.get(example.id) ?? 1 : 1;
    let status: ExampleStatus = 'not enough runs';
    if (result) {
      if (result.candidateRate === result.baselineRate || p > ALPHA) status = 'same';
      else status = (result.candidateRate ?? 0) > (result.baselineRate ?? 0) ? 'better' : 'worse';
    }
    return {
      id: example.id,
      label: example.label,
      status,
      baselinePass,
      baselineRuns: example.baseline.length,
      candidatePass,
      candidateRuns: example.candidate.length,
      baselineRate: example.baseline.length ? baselinePass / example.baseline.length : null,
      candidateRate: example.candidate.length ? candidatePass / example.candidate.length : null,
      baselineInterval: wilsonInterval(baselinePass, example.baseline.length),
      candidateInterval: wilsonInterval(candidatePass, example.candidate.length),
      p,
      judged: example.judged,
    };
  });

  const counts = {
    better: rows.filter((row) => row.status === 'better').length,
    worse: rows.filter((row) => row.status === 'worse').length,
    same: rows.filter((row) => row.status === 'same').length,
    notEnough: rows.filter((row) => row.status === 'not enough runs').length,
  };
  const overall: Overall = counts.better > 0 && counts.worse === 0 ? 'better' : counts.worse > 0 && counts.better === 0 ? 'worse' : "can't tell";
  const headline = overall === 'better'
    ? `Better on ${counts.better} ${counts.better === 1 ? 'example' : 'examples'}, worse on none.`
    : overall === 'worse'
      ? `Worse on ${counts.worse} ${counts.worse === 1 ? 'example' : 'examples'}, better on none.`
      : counts.better && counts.worse
        ? "Can't tell: it got better on some examples and worse on others."
        : "Can't tell: no example changed by a difference that is proven.";

  const reasons: string[] = [];
  const fewest = Math.min(...examples.flatMap((example) => [example.baseline.length, example.candidate.length]));
  if (fewest < PROVEN_MIN_RUNS) reasons.push(`fewer than ${PROVEN_MIN_RUNS} runs on one side`);
  if (examples.some((example) => example.judged)) reasons.push('a judge model scored some results');
  const runsEach = Math.max(...examples.flatMap((example) => [example.baseline.length, example.candidate.length]));
  const notProven = overall === "can't tell" || reasons.length
    ? `Not proven: ${runsEach} ${runsEach === 1 ? 'run' : 'runs'} each at most${reasons.length ? `; ${reasons.join('; ')}` : ''}. A gap this size can be chance.`
    : null;
  return { overall, headline, examples: rows, counts, notProven };
}
