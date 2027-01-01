import { describe, expect, it } from 'vitest';
import { improveViewOf } from '../view';
import type { LoopState } from '../state';

// V2_H points C and D: no limit is no limit; an error's text is never an idea.

const state = (rounds: Array<{ n: number; idea: string; status: 'discarded' | 'no_change'; reason: string }>): LoopState =>
  ({
    settings: { direction: 'lower', noGainRounds: 8 },
    status: 'running',
    note: '',
    start: { commit: 'a', runs: [120], median: 120 },
    best: { commit: 'a', branch: '', runs: [120], median: 120 },
    rounds: rounds.map((r) => ({ ...r, files: [], at: 0 })),
    running: null,
  }) as never;

describe('the improve view words (V2_H points C and D)', () => {
  it('C: a goal with no time limit set says so, so the page shows no "of" figure', () => {
    const view = improveViewOf(state([]), { status: 'active', maxMs: 2160 * 3_600_000, usedMs: 60_000, limitSet: false });
    expect(view.limitSet).toBe(false);
    const limited = improveViewOf(state([]), { status: 'active', maxMs: 2 * 3_600_000, usedMs: 60_000, limitSet: true });
    expect(limited.limitSet).toBe(true);
  });

  it('D: an error shown as the idea goes under Result, and the Idea column says no idea was named', () => {
    const error = 'The "freerouter" provider is not configured (no API key found), so Code mode cannot run autonomously.';
    const view = improveViewOf(state([{ n: 1, idea: error, status: 'no_change', reason: 'No change was made. Not measured: the number cannot have moved.' }]), { status: 'active', maxMs: 1, usedMs: 0 });
    expect(view.rounds[0]!.idea).toBe('No idea named');
    expect(view.rounds[0]!.reason).toContain('not configured');
    expect(view.rounds[0]!.reason).toContain('No change was made');
  });

  it('D: a real idea is shown as it was tried', () => {
    const view = improveViewOf(state([{ n: 1, idea: 'Cache the parsed config', status: 'discarded', reason: 'No clear gain.' }]), { status: 'active', maxMs: 1, usedMs: 0 });
    expect(view.rounds[0]).toMatchObject({ idea: 'Cache the parsed config', reason: 'No clear gain.' });
  });

  it('D: an idea that speaks of errors or failures is still an idea', () => {
    const ideas = ['Skip the failed lookups', 'Handle the error path once', 'Stop early when a match could not be better'];
    const view = improveViewOf(state(ideas.map((idea, at) => ({ n: at + 1, idea, status: 'discarded' as const, reason: 'No clear gain.' }))), { status: 'active', maxMs: 1, usedMs: 0 });
    expect(view.rounds.map((round) => round.idea).sort()).toEqual([...ideas].sort());
  });
});
