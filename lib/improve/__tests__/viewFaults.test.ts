import { describe, expect, it } from 'vitest';
import { improveViewOf } from '../view';
import type { LoopState } from '../state';

// V2_J point 0b: faults seen on the card in the coordinator's real run.

const base = (over: Partial<LoopState>): LoopState => ({
  version: 1, settings: { direction: 'lower' }, status: 'running', start: { commit: 'c', runs: [5], median: 5 }, best: { commit: 'c', branch: '', runs: [5], median: 5 },
  rounds: [], ruledOut: [], running: null, note: '', usedMs: 0, ...over,
} as unknown as LoopState);
const goal = { status: 'active', maxMs: 0, usedMs: 60_000 };

describe('the card reads what the loop is doing (V2_J point 0b)', () => {
  it('names no round as running once the goal was stopped', () => {
    const state = base({ status: 'stopped', running: { round: 6, dir: 'r6', idea: 'batch it', startedAt: 1 } as LoopState['running'] });
    expect(improveViewOf(state, { status: 'stopped', maxMs: 1, usedMs: 1 }, undefined, 2).running).toBeUndefined();
    const going = { ...state, status: 'running', start: { median: 5 } } as LoopState;
    expect(improveViewOf(going, { status: 'active', maxMs: 1, usedMs: 1 }, undefined, 2).running?.round).toBe(6);
  });

  it('counts the round that is running: the time used grows before the round ends', () => {
    const state = base({ running: { round: 2, dir: 'r2', idea: '', startedAt: 1_000_000 } as LoopState['running'] });
    expect(improveViewOf(state, goal, null, 1_000_000 + 8 * 60_000).usedMs).toBe(60_000 + 8 * 60_000);
    expect(improveViewOf(base({}), goal, null, 1_000_000).usedMs).toBe(60_000);
    for (const status of ['stopped', 'waiting', 'done']) expect(improveViewOf(state, { ...goal, status }, null, 1_000_000 + 8 * 60_000).usedMs, status).toBe(60_000);
  });

  it('does not say "round 2: round 2" when the idea is only the round number', () => {
    const state = base({ running: { round: 2, dir: 'r2', idea: 'round 2', startedAt: 1 } as LoopState['running'] });
    expect(improveViewOf(state, goal, null, 2).running).toEqual({ round: 2, idea: '' });
  });

  it('does not repeat the outcome at the start of the reason', () => {
    const state = base({ rounds: [{ n: 1, idea: 'cache it', status: 'no_change', reason: 'No change was made. Not measured: the number cannot have moved.', files: [], at: 1 }] as unknown as LoopState['rounds'] });
    const row = improveViewOf(state, goal, null, 2).rounds[0]!;
    expect(row.outcome).toBe('No change was made');
    expect(row.reason).toBe('Not measured: the number cannot have moved.');
  });
});
