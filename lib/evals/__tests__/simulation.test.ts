/**
 * Simulated versions whose true pass rates are set by us. Seeded, so the numbers are the same each run. The point is the
 * false "better": how often the verdict says "better" when the two versions are equal.
 */
import { describe, expect, it } from 'vitest';
import { compareExamples, type ExampleRuns } from '../verdict';

/** A small seeded generator (mulberry32), so the simulation is the same on every run. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Scenario { name: string; examples: number; runs: number; shift: number; trials: number }

/** Each example gets its own true rate for the baseline; the candidate is the same rate plus the shift (capped to 0 to 1). */
export function simulate(scenario: Scenario, seed: number): { better: number; worse: number; cantTell: number; trials: number } {
  const random = rng(seed);
  const counts = { better: 0, worse: 0, cantTell: 0 };
  for (let trial = 0; trial < scenario.trials; trial += 1) {
    const examples: ExampleRuns[] = [];
    for (let e = 0; e < scenario.examples; e += 1) {
      const base = 0.15 + random() * 0.8;
      const cand = Math.min(0.99, Math.max(0.01, base + scenario.shift));
      const draw = (p: number) => Array.from({ length: scenario.runs }, () => random() < p);
      examples.push({ id: `e${e}`, label: `Example ${e}`, baseline: draw(base), candidate: draw(cand), judged: false });
    }
    const overall = compareExamples(examples).overall;
    if (overall === 'better') counts.better += 1;
    else if (overall === 'worse') counts.worse += 1;
    else counts.cantTell += 1;
  }
  return { ...counts, trials: scenario.trials };
}

const scenarios: Scenario[] = [
  { name: 'equal, 1 example, 5 runs', examples: 1, runs: 5, shift: 0, trials: 1000 },
  { name: 'equal, 5 examples, 5 runs', examples: 5, runs: 5, shift: 0, trials: 1000 },
  { name: 'equal, 5 examples, 10 runs', examples: 5, runs: 10, shift: 0, trials: 1000 },
  { name: 'slightly better (+0.10), 5 examples, 10 runs', examples: 5, runs: 10, shift: 0.1, trials: 1000 },
  { name: 'clearly better (+0.35), 1 example, 5 runs', examples: 1, runs: 5, shift: 0.35, trials: 1000 },
  { name: 'clearly better (+0.35), 5 examples, 5 runs', examples: 5, runs: 5, shift: 0.35, trials: 1000 },
  { name: 'clearly better (+0.35), 1 example, 10 runs', examples: 1, runs: 10, shift: 0.35, trials: 1000 },
  { name: 'clearly better (+0.35), 5 examples, 10 runs', examples: 5, runs: 10, shift: 0.35, trials: 1000 },
];

describe('verdict, simulated versions', () => {
  for (const scenario of scenarios) {
    it(`${scenario.name}`, () => {
      const result = simulate(scenario, 20270101);
      // Printed for the report, so the numbers are visible in the run log.
      console.log(`${scenario.name}: better ${result.better}, worse ${result.worse}, can't tell ${result.cantTell} of ${result.trials}`);
      expect(result.better + result.worse + result.cantTell).toBe(result.trials);
    });
  }

  it('says "better" no more than 5 in 100 times when nothing changed', () => {
    const equal = simulate({ name: 'equal', examples: 5, runs: 5, shift: 0, trials: 1000 }, 7);
    expect(equal.better / equal.trials).toBeLessThanOrEqual(0.05);
  });
});
