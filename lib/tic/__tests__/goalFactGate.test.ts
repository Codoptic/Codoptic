// @vitest-environment node
/**
 * The goal engine takes the computed facts before the model's check. A failed fact is never met, even when the model says it
 * is, and the model is not asked at all; the reason the person sees is the fact that failed.
 */
import { describe, expect, it } from 'vitest';
import { runGoal, type GoalDeps, type GoalState } from '../goal';

function harness(facts: { ok: boolean; problems: string[]; quotes: string[] }, verdict = { met: true, reason: 'The model says it is met.' }) {
  const judged: string[] = [];
  const deps: GoalDeps = {
    now: () => Date.now(),
    sleep: async () => undefined,
    turn: async () => ({ text: 'Wrote the ledger.', evidence: 'file_write: Saved ledger.md.' }),
    judge: async (input) => {
      judged.push(input.summary);
      return verdict;
    },
    facts: async () => facts,
    waitForAnswer: async () => null,
    save: async () => undefined,
    maxTurns: 1,
    maxMs: 60_000,
  };
  const start: GoalState = { condition: 'trial/ledger.md has a grand total equal to the sum of the invoices', turns: 0, startedAt: Date.now() };
  return { deps, judged, start };
}

describe('a goal is met only when the computed facts hold', () => {
  it('a grand total the files contradict is never met, even when the model says met, and the model is not asked', async () => {
    const { deps, judged, start } = harness({ ok: false, problems: ['The grand total in trial/ledger.md is 8,407.86, but the totals in trial/invoices add up to 8357.96.'], quotes: [] });
    const state = await runGoal(start, { ...deps, maxTurns: 1 }, new AbortController().signal);
    expect(state.ended).not.toBe('met');
    expect(state.ended).toBe('out_of_time');
    expect(state.lastReason).toContain('8357.96');
    expect(judged).toEqual([]);
  });

  it('when the facts hold, the model’s check decides as before', async () => {
    const { deps, judged, start } = harness({ ok: true, problems: [], quotes: ['trial/ledger.md, grand total: $8,357.96'] });
    const state = await runGoal(start, deps, new AbortController().signal);
    expect(state.ended).toBe('met');
    expect(judged).toHaveLength(1);
  });

  it('when the facts keep saying no and the model says the work is done, the person settles it and the work is left alone', async () => {
    let n = 0;
    const { deps, start } = harness({ ok: false, problems: [], quotes: [] });
    const prompts: string[] = [];
    const asked: string[] = [];
    const state = await runGoal(start, {
      ...deps,
      maxTurns: 50,
      turn: async (prompt) => { prompts.push(prompt); return { text: 'All done.', evidence: 'file_read: the ledger' }; },
      // The figures in the complaint move each turn; it is the same complaint.
      facts: async () => ({ ok: false, problems: [`ledger.md gives ${(n += 1)}.00 and has no row for January.`], quotes: [] }),
      waiting: (question) => { asked.push(question); },
      waitForAnswer: async () => 'Yes, it is done',
    }, new AbortController().signal);
    expect(state.ended).toBe('met');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('no row for January');
    expect(prompts.join('\n')).not.toContain('Change your approach');
    expect(state.turns).toBeLessThanOrEqual(5);
  });
});
