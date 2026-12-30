// @vitest-environment node
/**
 * A goal reads the real error of a turn or check. A rate limit, an outage or a model that is not running is waited out and
 * tried again; anything else ends the goal with its real reason, never with a made-up one.
 */
import { describe, expect, it } from 'vitest';
import { goalOutcomeWords, runGoal, type GoalDeps, type GoalState, type TurnResult } from '../goal';

function rateLimited(): Error {
  return Object.assign(new Error('Too many requests. Wait a little.'), { status: 429 });
}

function noLocal(): Error {
  return Object.assign(new Error('This needs the model on this Mac, because it involves your private data, and that model isn’t running. Start it, then ask again.'), { name: 'NoLocalModel' });
}

function deps(over: Partial<GoalDeps> & { turns: (TurnResult | Error | null)[] }): { deps: GoalDeps; prompts: string[]; waits: string[]; resumed: number[]; sleeps: number[] } {
  const prompts: string[] = [];
  const waits: string[] = [];
  const resumed: number[] = [];
  const sleeps: number[] = [];
  const queue = [...over.turns];
  const { turns: _turns, ...rest } = over;
  return {
    prompts,
    waits,
    resumed,
    sleeps,
    deps: {
      now: () => Date.now(),
      sleep: async (ms) => { sleeps.push(ms); },
      turn: async (prompt) => {
        prompts.push(prompt);
        const next = queue.shift();
        if (next instanceof Error) throw next;
        return next ?? { text: 'Done.', evidence: 'The file was read back.' };
      },
      judge: async () => ({ met: true, reason: 'Met.' }),
      waitForAnswer: async () => null,
      waiting: (question) => { waits.push(question); },
      resumed: () => { resumed.push(1); },
      save: async () => undefined,
      maxTurns: 50,
      maxMs: 60 * 60_000,
      ...rest,
    },
  };
}

const start = (): GoalState => ({ condition: 'the report is saved', turns: 0, startedAt: Date.now() });

describe('a goal reads the real error of a turn', () => {
  it('a rate limit waits and tries again; the cut-off turn is told so and nothing is reported as failed', async () => {
    const { deps: d, prompts, sleeps } = deps({ turns: [rateLimited(), { text: 'Saved.', evidence: 'Saved report.txt.' }] });
    const state = await runGoal(start(), d, new AbortController().signal);
    expect(state.ended).toBe('met');
    expect(sleeps.length).toBeGreaterThan(0);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('may have been cut off');
  });

  it('an outage on the check waits and checks again, without spending a turn', async () => {
    let checks = 0;
    const { deps: d, sleeps } = deps({
      turns: [{ text: 'Saved.', evidence: 'Saved report.txt.' }],
      judge: async () => {
        checks += 1;
        if (checks === 1) throw Object.assign(new Error('The service is down.'), { status: 502 });
        return { met: true, reason: 'Met.' };
      },
    });
    const state = await runGoal(start(), d, new AbortController().signal);
    expect(state.ended).toBe('met');
    expect(state.turns).toBe(1);
    expect(sleeps.length).toBeGreaterThan(0);
  });

  it('a model on this Mac that is not running makes the goal wait with a plain question, then carry on by itself', async () => {
    const { deps: d, waits, resumed, sleeps } = deps({ turns: [noLocal(), { text: 'Saved.', evidence: 'Saved report.txt.' }] });
    const state = await runGoal(start(), d, new AbortController().signal);
    expect(state.ended).toBe('met');
    expect(waits).toEqual(['This now needs the model on this Mac. Start it, and I will carry on.']);
    expect(resumed).toHaveLength(1);
    expect(sleeps.length).toBeGreaterThan(0);
    expect(state.question).toBeUndefined();
  });

  it('any other error ends the goal with its real reason, shown in the job card words', async () => {
    const { deps: d } = deps({ turns: [new Error('Your account has no credit left.')] });
    const state = await runGoal(start(), d, new AbortController().signal);
    expect(state.ended).toBe('failed');
    expect(goalOutcomeWords(state)).toContain('Your account has no credit left.');
    expect(goalOutcomeWords(state)).not.toContain('did not finish');
  });
});

describe('a model that goes missing for a while', () => {
  const missing = () => Object.assign(new Error('No key can call the model: every account answered 404.'), { status: 404, code: 'model_not_entitled' });

  it('is waited out, at most five minutes at a time, and the goal goes on', async () => {
    const set = deps({ turns: [...Array.from({ length: 12 }, missing), { text: 'Saved.', evidence: 'The file was read back.' }] });
    const state = await runGoal(start(), set.deps, new AbortController().signal);
    expect(state.ended).toBe('met');
    expect(set.sleeps).toHaveLength(12);
    expect(Math.max(...set.sleeps)).toBe(5 * 60_000);
  });
});
