import { describe, expect, it } from 'vitest';
import { improveViewOf, viewStateOf } from '@/lib/improve/view';
import type { LoopState, RoundRecord } from '@/lib/improve/state';

const settings = { id: 'imp-x', projectRoot: '/p', command: 'npm run bench', rule: { kind: 'line' as const, pattern: 'time: ([0-9.]+)' }, direction: 'lower' as const, runsPerMeasure: 5, maxRuns: 10, noGainRounds: 8, timeLimitMs: 3_600_000, measureTimeoutMs: 600_000 };
const base = (over: Partial<LoopState> = {}): LoopState => ({
  version: 1, settings, status: 'running', note: '', start: { commit: 'a', runs: [120, 121, 119], median: 120 }, best: { commit: 'b', branch: 'improve/round-2', runs: [96, 97, 95], median: 96 },
  frozen: null, rounds: [], ruledOut: [], running: null, usedMs: 600_000, owner: null, createdAt: 1, updatedAt: 2, ...over,
});
const goal = { status: 'active', maxMs: 3_600_000, usedMs: 600_000 };
const kept: RoundRecord = { n: 2, idea: 'cache the parsed config', status: 'kept', reason: 'Median 96 against 120.', files: ['src/a.ts'], bestMedian: 120, trialMedian: 96, gain: 24, spread: 2, branch: 'improve/round-2', at: 5 };
const lost: RoundRecord = { n: 3, idea: 'skip a step', status: 'refused', reason: 'Changed the measure.', files: ['bench.js'], at: 6 };

describe('improve view', () => {
  it('shows the first measure before any number is read', () => {
    const view = improveViewOf(null, goal);
    expect(view.state).toBe('first_measure');
    expect(view.startNumber).toBeUndefined();
    expect(view.rounds).toEqual([]);
  });

  it('reads the number at the start and now, and the gain in per cent', () => {
    const view = improveViewOf(base({ rounds: [kept] }), goal);
    expect(view.state).toBe('running');
    expect(view.startNumber).toBe(120);
    expect(view.nowNumber).toBe(96);
    expect(view.gainPct).toBe(20);
    expect(view.keptCount).toBe(1);
    expect(view.kept).toEqual([{ n: 2, idea: 'cache the parsed config', gainPct: 20, branch: 'improve/round-2' }]);
    expect(view.bestBranch).toBe('improve/round-2');
  });

  it('says how many runs each number is the median of (V2 point 3)', () => {
    const measured: RoundRecord = { ...kept, trialRuns: [96, 97, 95, 96, 98, 99], trialMedian: 96.5 };
    const view = improveViewOf(base({ rounds: [measured] }), goal);
    expect(view.startRuns).toBe(3);
    expect(view.nowRuns).toBe(3);
    expect(view.rounds[0]?.runs).toBe(6);
  });

  it('never shows the model\'s first sentence as the idea: the change is shown, or "No idea named" (V2 point 4)', () => {
    const narrated: RoundRecord = { n: 4, idea: "I'll make the pair count use a Map instead of nested loops.", status: 'refused', reason: 'Not measured.', files: ['pairs.js'], at: 7 };
    const unnamed: RoundRecord = { n: 5, idea: 'Let me look at the project first.', status: 'refused', reason: 'Not measured.', files: [], at: 8 };
    const named: RoundRecord = { n: 6, idea: 'Use a Uint32Array for the counts.', status: 'refused', reason: 'Not measured.', files: ['pairs.js'], at: 9 };
    const view = improveViewOf(base({ rounds: [narrated, unnamed, named] }), goal);
    expect(view.rounds.map((round) => round.idea)).toEqual(['Changed pairs.js', 'No idea named', 'Use a Uint32Array for the counts.']);
  });

  it('gives a gain in the right direction for higher-is-better', () => {
    const state = base({ settings: { ...settings, direction: 'higher' }, start: { commit: 'a', runs: [100], median: 100 }, best: { commit: 'b', branch: 'x', runs: [110], median: 110 } });
    expect(improveViewOf(state, goal).gainPct).toBe(10);
  });

  it('says why each round was not kept, in plain words', () => {
    const view = improveViewOf(base({ rounds: [kept, lost] }), goal);
    expect(view.rounds.map((round) => [round.n, round.kept, round.outcome])).toEqual([[2, true, 'Kept'], [3, false, 'Not kept: it changed the measure']]);
    expect(view.rounds[0]!.gainPct).toBe(20);
  });

  it('keeps only the last twelve rounds', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ ...lost, n: i + 1 }));
    const view = improveViewOf(base({ rounds: many }), goal);
    expect(view.rounds).toHaveLength(12);
    expect(view.rounds[0]!.n).toBe(4);
    expect(view.roundCount).toBe(15);
  });

  it('names each stop in words, and tells "no more gains" from a stuck loop by the loop\'s own line', () => {
    expect(viewStateOf(base({ status: 'paused' }), 'waiting')).toBe('waiting');
    expect(viewStateOf(base({ status: 'stopped' }), 'stopped')).toBe('stopped');
    expect(viewStateOf(base({ status: 'met' }), 'met')).toBe('met');
    expect(viewStateOf(base({ status: 'out_of_time' }), 'out_of_time')).toBe('out_of_time');
    expect(viewStateOf(base({ status: 'out_of_rounds' }), 'stalled')).toBe('round_limit');
    expect(viewStateOf(base({ status: 'stuck', note: 'No kept change in the last 8 rounds, after 3 kinds of idea.' }), 'stalled')).toBe('no_gain');
    expect(viewStateOf(base({ status: 'stuck', note: 'The measure fails on the starting version.' }), 'stalled')).toBe('stuck');
    expect(viewStateOf(base({ status: 'tampered', note: 'A measure file changed.' }), 'failed')).toBe('stuck');
  });

  it('carries the retry time only while the loop waits', () => {
    expect(improveViewOf(base({ status: 'paused', note: 'Model down.' }), { ...goal, status: 'waiting', improveRetryAt: 1234 }).retryAt).toBe(1234);
    expect(improveViewOf(base({ status: 'running' }), { ...goal, improveRetryAt: 1234 }).retryAt).toBeUndefined();
  });

  it('shows a round that is running', () => {
    const view = improveViewOf(base({ running: { round: 4, dir: 'x', idea: 'batch the reads', startedAt: 1 } as never }), goal);
    expect(view.running).toEqual({ round: 4, idea: 'batch the reads' });
  });
});
