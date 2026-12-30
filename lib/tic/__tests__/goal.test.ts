// @vitest-environment node
/**
 * "Keep working until ...": Tic runs its own turns towards the person's quoted finish line, saves its state after each turn,
 * is checked by the goal judge, waits through rate limits, and stops to ask when only the person can decide.
 */
import { describe, expect, it } from 'vitest';
import { goalFromWords, parseDecision, runGoal, goalSession, type GoalDeps, type GoalState } from '../goal';

const LINE = 'Book the office leases for the Sydney team.';

function fresh(overrides: Partial<GoalState> = {}): GoalState {
  return { condition: LINE, turns: 0, startedAt: 0, ...overrides };
}

/** Deps with a clock that moves only when sleep is called, and a judge that answers from a script. */
function deps(script: {
  turns: Array<{ text: string; evidence?: string; ask?: string } | Error>;
  verdicts?: Array<{ met: boolean; reason: string } | Error>;
  maxTurns?: number;
  maxMs?: number;
}) {
  const prompts: string[] = [];
  const saves: GoalState[] = [];
  const judged: string[] = [];
  const sleeps: number[] = [];
  let clock = 0;
  const verdicts = [...(script.verdicts ?? [])];
  const turns = [...script.turns];
  const d: GoalDeps = {
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    turn: async (prompt) => {
      prompts.push(prompt);
      const next = turns.shift() ?? { text: 'nothing new', evidence: '' };
      if (next instanceof Error) throw next;
      return { text: next.text, evidence: next.evidence ?? '', ask: next.ask };
    },
    judge: async (input) => {
      judged.push(input.summary);
      const next = verdicts.shift() ?? { met: false, reason: 'not yet' };
      if (next instanceof Error) throw next;
      return next;
    },
    save: async (state) => { saves.push({ ...state }); },
    maxTurns: script.maxTurns ?? 10,
    maxMs: script.maxMs ?? 60 * 60_000,
  };
  return { d, prompts, saves, judged, sleeps };
}

describe('keep working until', () => {
  it('quotes the finish line in every turn, and says met only once the check passes with something shown', async () => {
    const { d, prompts, saves } = deps({
      turns: [{ text: 'Searching listings.' }, { text: 'Booked.', evidence: 'Booking ref LEASE-42 confirmed.' }],
      verdicts: [{ met: false, reason: 'nothing booked' }, { met: true, reason: 'booking confirmed' }],
    });
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(state.ended).toBe('met');
    expect(state.turns).toBe(2);
    expect(prompts.every((prompt) => prompt.includes(`“${LINE}”`))).toBe(true);
    expect(saves.map((item) => item.turns)).toEqual([1, 2]);
  });

  it('does not say met when the check passes but nothing was shown', async () => {
    const { d } = deps({
      turns: [{ text: 'Booked, I think.', evidence: '' }, { text: 'Still no proof.', evidence: '' }],
      verdicts: [{ met: true, reason: 'says booked' }, { met: true, reason: 'says booked' }],
      maxTurns: 2,
    });
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(state.ended).toBe('out_of_time');
    expect(state.lastReason).toBe('Nothing has been shown yet that proves it.');
  });

  it('waits through a rate limit without spending a turn, then carries on', async () => {
    const limited = Object.assign(new Error('rate limited'), { status: 429 });
    const { d, sleeps } = deps({
      turns: [limited, { text: 'Booked.', evidence: 'Ref 42.' }],
      verdicts: [{ met: true, reason: 'booked' }],
    });
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(sleeps.length).toBe(1);
    expect(sleeps[0]).toBeGreaterThanOrEqual(30_000);
    expect(state.ended).toBe('met');
    expect(state.turns).toBe(1);
  });

  it('stops to ask when only the person can decide, and saves the question', async () => {
    const { d, judged } = deps({ turns: [{ text: 'Two sites fit.', ask: 'Which site: Ultimo or Chatswood?' }] });
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(state.ended).toBe('asked');
    expect(state.question).toBe('Which site: Ultimo or Chatswood?');
    expect(judged).toHaveLength(0);
  });

  it('stops at the time limit and at the turn budget, with the reason', async () => {
    const { d } = deps({ turns: [{ text: 'a' }, { text: 'b' }, { text: 'c' }], maxTurns: 2 });
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(state.ended).toBe('out_of_time');
    expect(state.turns).toBe(2);
  });

  it('a stop takes effect at the next turn boundary, and nothing more runs', async () => {
    const controller = new AbortController();
    const { d, prompts } = deps({ turns: [{ text: 'a' }, { text: 'b' }] });
    d.turn = async (prompt) => { prompts.push(prompt); controller.abort(); return { text: 'a', evidence: '' }; };
    const state = await runGoal(fresh(), d, controller.signal);
    expect(state.ended).toBe('stopped');
    expect(prompts).toHaveLength(1);
  });
});

describe('the goal in a private conversation', () => {
  it('the check runs on the local model only, and with no local model the goal does not start', async () => {
    const cloud = { name: 'cloud' } as never;
    const local = { name: 'local' } as never;
    expect(await goalSession({ private: true, local: async () => local, cloud: async () => cloud })).toEqual({ session: local });
    const refused = await goalSession({ private: true, local: async () => null, cloud: async () => cloud });
    expect(refused).toMatchObject({ refused: expect.stringContaining('No local model is ready') });
    expect(JSON.stringify(refused)).not.toContain('cloud');
  });
});

describe('starting a goal from words', () => {
  it('reads the finish line from "Keep working until ..." and needs the words', () => {
    expect(goalFromWords('Keep working until the leases are booked.')).toBe('the leases are booked.');
    expect(goalFromWords('keep working until')).toBeNull();
    expect(goalFromWords('Keep going')).toBeNull();
  });
});

describe('from a chat: keep working until', () => {
  it('starts a goal from the words, and says what it did; a refused start says why', async () => {
    const { jobWords, answerJobWords, setGoalStarter } = await import('../jobWords');
    expect(jobWords('Keep working until the leases are booked.')).toEqual({ kind: 'goal', condition: 'the leases are booked.' });
    const asked: Array<[string, string]> = [];
    setGoalStarter(async (ticId, condition) => { asked.push([ticId, condition]); return { refused: 'No local model is ready, so this goal cannot run on private words.' }; });
    const refusal = await answerJobWords('tic_goal_words', jobWords('Keep working until the leases are booked.')!);
    expect(refusal).toContain('No local model is ready');
    expect(asked).toEqual([['tic_goal_words', 'the leases are booked.']]);
    setGoalStarter(null);
  });
});

describe('the parts of a turn', () => {
  it('reads a "DECISION:" line as the question only the person can answer', () => {
    expect(parseDecision('Two sites fit.\nDECISION: Which site, Ultimo or Chatswood?')).toBe('Which site, Ultimo or Chatswood?');
    expect(parseDecision('Booked, ref 42.')).toBeUndefined();
  });
});
