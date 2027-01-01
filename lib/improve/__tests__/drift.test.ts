// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { decideKeep } from '../keepRule';

/**
 * Brief point 10: a load that changes inside a run, and a slow climb over the whole evening. The change is unchanged (the same
 * program), so every "keep" is a false one. 1,000 seeded runs of 30 rounds: an unchanged try may be kept in at most 1 run in 100.
 */
const RUNS = 1000;
const ROUNDS = 30;
const START_PAIRS = 5;
const MAX_PAIRS = 10;
const BATCH = 5;
const BASE = 200;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Counts the runs in which a try is kept at least once. `gain` is the try's true speed-up (0 for an unchanged program). The load is
 * drawn per run from the seed. Returns the number of kept runs.
 */
export function keptRuns(seed: number, noise: number, gain = 0): number {
  const random = mulberry32(seed);
  let runsWithKeep = 0;
  for (let run = 0; run < RUNS; run += 1) {
    // A step in the load at a random moment of the evening, and a slow climb over the whole evening.
    const stepAt = Math.floor(random() * ROUNDS * 2 * MAX_PAIRS);
    const stepTo = 1.2 + random() * 0.6;
    const climb = 0.0004 + random() * 0.0008;
    let tick = 0;
    const measure = (isTrial: boolean) => {
      tick += 1;
      const load = (tick >= stepAt ? stepTo : 1) * (1 + climb * tick);
      return BASE * (isTrial ? 1 - gain : 1) * load * (1 + (random() * 2 - 1) * noise);
    };
    let kept = false;
    for (let round = 0; round < ROUNDS && !kept; round += 1) {
      const best: number[] = [];
      const trial: number[] = [];
      // Best and change are measured in alternating order, in the same window, as the loop does.
      let turn = 0;
      const pair = () => {
        const first = turn % 2 === 0 ? best : trial;
        const second = first === best ? trial : best;
        first.push(measure(first === trial));
        second.push(measure(second === trial));
        turn += 1;
      };
      for (let i = 0; i < START_PAIRS; i += 1) pair();
      for (;;) {
        const decision = decideKeep({ best, trial, direction: 'lower', final: best.length >= MAX_PAIRS });
        if (decision.verdict === 'keep') {
          kept = true;
          break;
        }
        if (decision.verdict !== 'more' || best.length >= MAX_PAIRS) break;
        const add = Math.min(BATCH, MAX_PAIRS - best.length);
        for (let i = 0; i < add; i += 1) pair();
      }
    }
    if (kept) runsWithKeep += 1;
  }
  return runsWithKeep;
}

/** Kept runs for an unchanged try: the number to keep at or under 1 in 100. */
export const falseKeepRuns = (seed: number, noise: number) => keptRuns(seed, noise, 0);

describe('the keep rule under drift (brief point 10)', () => {
  it('an unchanged try is kept in at most 1 run in 100 when the load steps and climbs over 30 rounds (steady noise)', () => {
    const kept = falseKeepRuns(20270101, 0.005);
    console.log(`drift, steady noise: an unchanged try kept in ${kept} of ${RUNS} runs`);
    expect(kept).toBeLessThanOrEqual(RUNS / 100);
  });

  it('the same under noisy measures (uniform plus or minus 10%)', () => {
    const kept = falseKeepRuns(20270102, 0.1);
    console.log(`drift, noisy measures: an unchanged try kept in ${kept} of ${RUNS} runs`);
    expect(kept).toBeLessThanOrEqual(RUNS / 100);
  });

  it('a real 20% gain under the same drift is kept in at least 95 runs in 100 (the check is not only strict)', () => {
    const kept = keptRuns(20270103, 0.005, 0.2);
    console.log(`drift, real 20% gain, steady noise: kept in ${kept} of ${RUNS} runs`);
    expect(kept).toBeGreaterThanOrEqual(RUNS * 0.95);
  });
});
