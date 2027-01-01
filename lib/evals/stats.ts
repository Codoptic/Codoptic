/**
 * Statistics for repeated runs: the bench (scripts/agent-bench) and the Try-it comparison (lib/evals). Pure, so the rules
 * are tested without a model. Moved here from scripts/agent-bench/stats.ts, which re-exports it so the bench is unchanged.
 *
 * Two labels are compared with Fisher's exact test (two-sided, hand-written below). It is exact at any sample size, so it
 * suits the three to five repeats a bench can afford, where a normal approximation is not valid. The verdict is only
 * ever better, worse or can't tell.
 */

export const ALPHA = 0.05;

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function range(values: number[]): [number, number] | null {
  if (!values.length) return null;
  return [Math.min(...values), Math.max(...values)];
}

const logFactorials: number[] = [0];
function logFactorial(n: number): number {
  while (logFactorials.length <= n) logFactorials.push(logFactorials[logFactorials.length - 1]! + Math.log(logFactorials.length));
  return logFactorials[n]!;
}
export function logChoose(n: number, k: number): number {
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
}

/**
 * Two-sided Fisher exact p-value for a passes out of n in one label and b passes out of m in another.
 * Sums the probability of every split at least as unlikely as the observed one (the usual two-sided rule).
 */
export function fisherTwoSided(a: number, n: number, b: number, m: number): number {
  const total = n + m;
  const successes = a + b;
  const logProb = (x: number) => logChoose(successes, x) + logChoose(total - successes, n - x) - logChoose(total, n);
  const observed = logProb(a);
  let p = 0;
  for (let x = Math.max(0, successes - m); x <= Math.min(n, successes); x += 1) {
    const lp = logProb(x);
    // A small tolerance so splits with the same probability as the observed one count as at least as unlikely.
    if (lp <= observed + 1e-9) p += Math.exp(lp);
  }
  return Math.min(1, p);
}

/** The fewest repeats per label at which a clean split (all pass against all fail) reaches the alpha level. */
export function repeatsForClearSplit(alpha = ALPHA): number {
  for (let k = 1; k <= 100; k += 1) if (fisherTwoSided(k, k, 0, k) <= alpha) return k;
  return 100;
}

export type Verdict = 'better' | 'worse' | "can't tell";

export interface Comparison {
  verdict: Verdict;
  /** Two-sided Fisher p-value. 1 when either label has no counted attempts. */
  p: number;
  candidateRate: number | null;
  baselineRate: number | null;
  /** Repeats per label that the observed rates would need to reach alpha, or null when more than 200 would be needed. */
  repeatsToDecide: number | null;
  /** Repeats per label for a clean split, so a "can't tell" can be read as "too few repeats" rather than "no difference". */
  repeatsForClearSplit: number;
  note: string;
}

/**
 * Compares the candidate label with the baseline on counted attempts (outage attempts excluded by the caller).
 * better or worse only when the split is significant at alpha; otherwise can't tell.
 */
export function compareOutcomes(baseline: boolean[], candidate: boolean[], alpha = ALPHA): Comparison {
  const clear = repeatsForClearSplit(alpha);
  if (!baseline.length || !candidate.length) {
    return { verdict: "can't tell", p: 1, candidateRate: null, baselineRate: null, repeatsToDecide: null, repeatsForClearSplit: clear, note: 'No counted attempts on one side.' };
  }
  const bPass = baseline.filter(Boolean).length;
  const cPass = candidate.filter(Boolean).length;
  const bRate = bPass / baseline.length;
  const cRate = cPass / candidate.length;
  const p = fisherTwoSided(cPass, candidate.length, bPass, baseline.length);
  const significant = p <= alpha && cRate !== bRate;
  const verdict: Verdict = significant ? (cRate > bRate ? 'better' : 'worse') : "can't tell";
  const repeatsToDecide = significant ? null : repeatsAtRates(cRate, bRate, alpha);
  const note = significant
    ? `p = ${p.toFixed(3)} with ${candidate.length} and ${baseline.length} counted attempts.`
    : repeatsToDecide !== null
      ? `p = ${p.toFixed(3)}. At these rates, about ${repeatsToDecide} repeats per label would reach p ≤ ${alpha}. A clean split needs at least ${clear} repeats per label to reach p ≤ ${alpha}.`
      : `p = ${p.toFixed(3)}. The rates are too close to decide with up to 200 repeats per label.`;
  return { verdict, p, candidateRate: cRate, baselineRate: bRate, repeatsToDecide, repeatsForClearSplit: clear, note };
}

/** Smallest k per label at which the observed rates, scaled to k repeats, reach alpha. */
function repeatsAtRates(cRate: number, bRate: number, alpha: number): number | null {
  for (let k = 2; k <= 200; k += 1) {
    const c = Math.round(cRate * k);
    const b = Math.round(bRate * k);
    if (c !== b && fisherTwoSided(c, k, b, k) <= alpha) return k;
  }
  return null;
}

/**
 * A Wilson score interval for a pass rate: k passes out of n, at about 95% (z = 1.96). Unlike the plain normal interval it
 * stays inside 0 to 1 and is not zero-width at 0 or n passes, so small counts still show how little they say.
 */
export function wilsonInterval(k: number, n: number, z = 1.959964): [number, number] | null {
  if (n <= 0) return null;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/**
 * The exact distribution of the candidate's passes in one example, given the example's total passes (k of N), with n candidate
 * runs drawn. Hypergeometric: under "the two versions are the same", the candidate's passes are a random draw from the pooled runs.
 * Returns the probability of each count 0..min(k, n).
 */
export function hypergeometricPmf(N: number, k: number, n: number): number[] {
  const out: number[] = [];
  for (let x = 0; x <= Math.min(k, n); x += 1) {
    if (n - x > N - k || n - x < 0) out.push(0);
    else out.push(Math.exp(logChoose(k, x) + logChoose(N - k, n - x) - logChoose(N, n)));
  }
  return out;
}

/**
 * One exact test over the whole set, stratified by example: each example's pooled passes are fixed, and the candidate's total
 * passes are the sum of independent hypergeometric draws. Two-sided: the probability of every total at least as unlikely as the
 * observed one. Nothing is pooled across examples before the test, so one hard example cannot hide a change or fake one.
 */
export function stratifiedTwoSided(strata: Array<{ baselinePass: number; baselineRuns: number; candidatePass: number; candidateRuns: number }>): { p: number; observed: number; expected: number } {
  let dist = [1];
  let expected = 0;
  let observed = 0;
  for (const s of strata) {
    const N = s.baselineRuns + s.candidateRuns;
    const k = s.baselinePass + s.candidatePass;
    if (N === 0 || s.candidateRuns === 0 || s.baselineRuns === 0) continue;
    const pmf = hypergeometricPmf(N, k, s.candidateRuns);
    const next = new Array<number>(dist.length + pmf.length - 1).fill(0);
    dist.forEach((a, i) => pmf.forEach((b, j) => { next[i + j] = (next[i + j] ?? 0) + a * b; }));
    dist = next;
    expected += (s.candidateRuns * k) / N;
    observed += s.candidatePass;
  }
  if (observed === 0 && expected === 0 && dist.length <= 1) return { p: 1, observed, expected };
  const pObserved = dist[observed] ?? 0;
  let p = 0;
  for (const q of dist) if (q <= pObserved * (1 + 1e-9)) p += q;
  return { p: Math.min(1, p), observed, expected };
}

// Exact null distribution of the Mann-Whitney U for sample sizes (i, j): counts[u] = arrangements with U = u.
const countsCache = new Map<string, number[]>();
function uCounts(i: number, j: number): number[] {
  if (i === 0 || j === 0) return [1];
  const key = `${i},${j}`;
  const cached = countsCache.get(key);
  if (cached) return cached;
  const a = uCounts(i - 1, j);
  const b = uCounts(i, j - 1);
  const out = new Array<number>(i * j + 1).fill(0);
  for (let u = 0; u <= i * j; u += 1) {
    // The largest value overall is either from the first sample (it beats all j of the second) or from the second (beats none).
    const fromFirst = u - j >= 0 && u - j < a.length ? a[u - j]! : 0;
    const fromSecond = u < b.length ? b[u]! : 0;
    out[u] = fromFirst + fromSecond;
  }
  countsCache.set(key, out);
  return out;
}

/** Standard normal upper-tail probability (Abramowitz and Stegun 7.1.26 erf approximation). */
function upperNormal(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  const cdf = 0.5 * (1 + Math.sign(z) * erf);
  return 1 - cdf;
}

/**
 * One-sided p-value that `first` is smaller than `second` (lower is better already applied by the caller).
 * Exact when the values have no ties and the samples are small; normal approximation with a tie correction otherwise.
 */
/**
 * One-sided p-value that `first` is smaller than `second`: the Mann-Whitney rank test (exact for small samples without ties).
 * Moved here from lib/improve/keepRule.ts so the evals and the improve loop share one rank test.
 */
export function mannWhitneySmaller(first: number[], second: number[]): number {
  const n1 = first.length;
  const n2 = second.length;
  // U = pairs where the first value is smaller (ties count half). Large U means the first is better.
  let u = 0;
  for (const x of first) for (const y of second) u += x < y ? 1 : x === y ? 0.5 : 0;
  const pooled = [...first, ...second].sort((a, b) => a - b);
  let hasTies = false;
  for (let k = 1; k < pooled.length; k += 1) if (pooled[k] === pooled[k - 1]) hasTies = true;
  if (!hasTies && n1 <= 20 && n2 <= 20) {
    const counts = uCounts(n1, n2);
    let total = 0;
    for (const c of counts) total += c;
    let tail = 0;
    for (let k = 0; k < counts.length; k += 1) if (k >= u) tail += counts[k]!;
    return tail / total;
  }
  const N = n1 + n2;
  let tieTerm = 0;
  let k = 0;
  while (k < pooled.length) {
    let m = k;
    while (m + 1 < pooled.length && pooled[m + 1] === pooled[k]) m += 1;
    const t = m - k + 1;
    tieTerm += t * t * t - t;
    k = m + 1;
  }
  const mean = (n1 * n2) / 2;
  const variance = ((n1 * n2) / 12) * (N + 1 - tieTerm / (N * (N - 1)));
  if (variance <= 0) return 1;
  return upperNormal((u - mean - 0.5) / Math.sqrt(variance));
}
