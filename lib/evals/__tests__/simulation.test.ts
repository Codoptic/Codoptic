/**
 * Simulated versions whose true pass rates are set by us, with mixed difficulty per example. Seeded, so the numbers are the same
 * on every run. Checks: how often "better" is said when the versions are equal (with up to two looks), and how often a real gain
 * is found at 1, 3, 5 and 10 examples.
 */
import { describe, expect, it } from 'vitest';
import { ALPHA_PER_LOOK, compareExamples, MAX_LOOKS, type ExampleRuns } from '../verdict';

/** A small seeded generator (mulberry32), so the simulation is the same on every run. */
export function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Scenario { examples: number; runs: number; shift: number; trials: number; looks: number }

/**
 * Each example has its own difficulty (baseline pass rate, 0.15 to 0.95). The candidate is the same plus `shift`, capped to 0.01 to
 * 0.99. Looks: after the first look with `runs` runs each, a "can't tell" is extended by `runs` more, and the verdict is read again
 * with the looks' alpha. A "better" at any look ends the comparison, as a person who stops on a good result would.
 */
export function simulate(scenario: Scenario, seed: number): { better: number; worse: number; cantTell: number; trials: number } {
  const random = rng(seed);
  const counts = { better: 0, worse: 0, cantTell: 0 };
  for (let trial = 0; trial < scenario.trials; trial += 1) {
    const difficulty = Array.from({ length: scenario.examples }, () => ({ base: 0.15 + random() * 0.8 }));
    const draws = difficulty.map(({ base }) => {
      const cand = Math.min(0.99, Math.max(0.01, base + scenario.shift));
      const total = scenario.runs * MAX_LOOKS;
      return {
        baseline: Array.from({ length: total }, () => random() < base),
        candidate: Array.from({ length: total }, () => random() < cand),
      };
    });
    let overall = "can't tell";
    for (let look = 1; look <= scenario.looks; look += 1) {
      const n = scenario.runs * look;
      const examples: ExampleRuns[] = draws.map((draw, e) => ({ id: `e${e}`, label: `Example ${e}`, baseline: draw.baseline.slice(0, n), candidate: draw.candidate.slice(0, n), judged: false }));
      overall = compareExamples(examples, undefined, ALPHA_PER_LOOK, look).overall;
      if (overall !== "can't tell") break;
    }
    if (overall === 'better') counts.better += 1;
    else if (overall === 'worse') counts.worse += 1;
    else counts.cantTell += 1;
  }
  return { ...counts, trials: scenario.trials };
}

describe('verdict, simulated versions', () => {
  it('equal versions, mixed difficulty, 5 runs, up to two looks: "better" is said no more than 5 times in 100', () => {
    const rows = [1, 3, 5, 10].map((examples) => ({ examples, ...simulate({ examples, runs: 5, shift: 0, trials: 1500, looks: 2 }, 20270101 + examples) }));
    for (const row of rows) console.log(`equal, ${row.examples} examples, 5 runs, 2 looks: better ${row.better} of ${row.trials} (${((100 * row.better) / row.trials).toFixed(2)}%)`);
    for (const row of rows) expect(row.better / row.trials).toBeLessThanOrEqual(0.05);
  });

  it('a real gain of 0.35, 5 runs, one look: how often it is found, by number of examples', () => {
    const rows = [1, 3, 5, 10].map((examples) => ({ examples, ...simulate({ examples, runs: 5, shift: 0.35, trials: 1000, looks: 1 }, 42 + examples) }));
    for (const row of rows) console.log(`gain 0.35, ${row.examples} examples, 5 runs, 1 look: better ${((100 * row.better) / row.trials).toFixed(1)}%`);
    // More examples can only show the same gain at least as often.
    expect(rows[3]!.better).toBeGreaterThanOrEqual(rows[0]!.better);
  });
});
