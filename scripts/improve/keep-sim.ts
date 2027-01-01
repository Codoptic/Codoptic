/**
 * Simulates the improve-by-number keep rule (lib/improve/keepRule.ts) over whole runs of 30 rounds, with seeded random numbers.
 *
 * Each round the best and the change are measured in the same window, interleaved (best, change, best, change ...), so a
 * load that starts halfway hits both sides alike. Start with 5 pairs; on "more" add 5 pairs, up to 10; the last look is final.
 * Scenarios: no change, and real gains of 2%, 5% and 20% per round. Noise is steady (0.5% sd) or noisy (uniform ±10%).
 * Load is either none or a 1.5x slowdown from round 15. Figures are printed as measured; nothing is tuned to them here.
 *
 * Run: npx tsx scripts/improve/keep-sim.ts [trials] [alpha]
 */
import { DEFAULT_ALPHA, decideKeep } from '../../lib/improve/keepRule';

const TRIALS = Number(process.argv[2] ?? 3000);
const ALPHA = Number(process.argv[3] ?? DEFAULT_ALPHA);
const ROUNDS = 30;
const START_PAIRS = 5;
const MAX_PAIRS = 10;
const LOAD_FROM_ROUND = 15;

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

type Noise = 'steady' | 'noisy';
type Load = 'none' | 'halfway';

interface Scenario {
  name: string;
  gain: number;
  noise: Noise;
  load: Load;
}

function noiseFactor(rand: () => number, noise: Noise): number {
  if (noise === 'noisy') return 1 + (rand() * 2 - 1) * 0.1;
  // Box-Muller normal, sd 0.5%.
  const u = Math.max(rand(), 1e-12);
  const v = rand();
  return 1 + Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * 0.005;
}

interface Result {
  falseKeepRuns: number;
  realKeepRounds: number;
  realChangeRounds: number;
  finalGainPct: number[];
  wrongKeeps: number;
  runsUsed: number[];
}

function simulate(s: Scenario, seed: number): Result {
  const rand = mulberry32(seed);
  const result: Result = { falseKeepRuns: 0, realKeepRounds: 0, realChangeRounds: 0, finalGainPct: [], wrongKeeps: 0, runsUsed: [] };
  for (let trial = 0; trial < TRIALS; trial += 1) {
    let current = 100;
    const start = current;
    let wrong = false;
    for (let round = 1; round <= ROUNDS; round += 1) {
      const load = s.load === 'halfway' && round >= LOAD_FROM_ROUND ? 1.5 : 1;
      const changeValue = s.gain > 0 ? current * (1 - s.gain) : current;
      if (s.gain > 0) result.realChangeRounds += 1;
      const best: number[] = [];
      const trialRuns: number[] = [];
      const addPairs = (n: number) => {
        for (let k = 0; k < n; k += 1) {
          best.push(current * load * noiseFactor(rand, s.noise));
          trialRuns.push(changeValue * load * noiseFactor(rand, s.noise));
        }
      };
      addPairs(START_PAIRS);
      let decision = decideKeep({ best, trial: trialRuns, direction: 'lower', alpha: ALPHA });
      while (decision.verdict === 'more' && best.length < MAX_PAIRS) {
        addPairs(Math.min(5, MAX_PAIRS - best.length));
        decision = decideKeep({ best, trial: trialRuns, direction: 'lower', alpha: ALPHA, final: best.length >= MAX_PAIRS });
      }
      if (decision.verdict === 'keep') {
        if (changeValue < current) {
          if (s.gain > 0) result.realKeepRounds += 1;
        } else {
          wrong = true;
          result.wrongKeeps += 1;
        }
        current = changeValue;
      }
      result.runsUsed.push(best.length + trialRuns.length);
    }
    if (wrong) result.falseKeepRuns += 1;
    result.finalGainPct.push((start - current) / start);
  }
  return result;
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(2)}%` : 'n/a');
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
};

const scenarios: Scenario[] = [];
for (const gain of [0, 0.02, 0.05, 0.2]) {
  for (const noise of ['steady', 'noisy'] as Noise[]) {
    for (const load of ['none', 'halfway'] as Load[]) {
      const name = `${gain === 0 ? 'no change' : `${gain * 100}% gain`} | ${noise} | load ${load}`;
      scenarios.push({ name, gain, noise, load });
    }
  }
}

console.log(`Improve keep rule simulation: ${TRIALS} seeded runs of ${ROUNDS} rounds each, alpha ${ALPHA}, start ${START_PAIRS} pairs, up to ${MAX_PAIRS}.`);
console.log('scenario | runs with a wrong keep (of runs) | wrong keeps per round | real gains kept (of real-gain rounds) | median total gain after 30 rounds | median runs per round');
let seed = 20270101;
for (const s of scenarios) {
  seed += 1;
  const r = simulate(s, seed);
  const rounds = TRIALS * ROUNDS;
  const perRound = r.wrongKeeps / rounds;
  console.log(
    `${s.name} | ${r.falseKeepRuns} of ${TRIALS} (${pct(r.falseKeepRuns, TRIALS)}) | ${perRound.toFixed(4)} | ${
      s.gain > 0 ? `${r.realKeepRounds} of ${r.realChangeRounds} (${pct(r.realKeepRounds, r.realChangeRounds)})` : 'n/a'
    } | ${(median(r.finalGainPct) * 100).toFixed(1)}% | ${median(r.runsUsed)}`,
  );
}
