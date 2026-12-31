// @vitest-environment node
/**
 * "Keep working until ...": Tic runs its own turns towards the person's quoted finish line, saves its state after each turn,
 * is checked by the goal judge, waits through rate limits, and stops to ask when only the person can decide.
 */
import { describe, expect, it } from 'vitest';
import { goalFromWords, goalLimitOf, goalOutcomeWords, extendGoal, parseDecision, resumeGoalState, runGoal, goalSession, type CardEnd, type GoalDeps, type GoalState } from '../goal';

const LINE = 'Book the office leases for the Sydney team.';

function fresh(overrides: Partial<GoalState> = {}): GoalState {
  return { condition: LINE, turns: 0, startedAt: 0, ...overrides };
}

/** Deps with a clock that moves only when sleep is called, and a judge that answers from a script. */
function deps(script: {
  turns: Array<{ text: string; evidence?: string; ask?: string } | Error>;
  verdicts?: Array<{ met: boolean; reason: string } | Error>;
  answers?: string[];
  maxTurns?: number;
  maxMs?: number;
}) {
  const prompts: string[] = [];
  const saves: GoalState[] = [];
  const judged: string[] = [];
  const sleeps: number[] = [];
  const waiting: string[] = [];
  let clock = 0;
  const verdicts = [...(script.verdicts ?? [])];
  const turns = [...script.turns];
  const answers = [...(script.answers ?? [])];
  const d: GoalDeps = {
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    waitForAnswer: async () => answers.shift() ?? null,
    waiting: (question) => { waiting.push(question); },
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
  return { d, prompts, saves, judged, sleeps, waiting };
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
    // Each turn is saved before it starts (so a restart knows what was in progress) and again when it ends.
    expect(saves.filter((item) => !item.inTurn).map((item) => item.turns)).toEqual([1, 2]);
  });

  it('keeps what code found in the files in front of the model until it is fixed, whatever is decided in between', async () => {
    const wrong = 'report.md gives 3199.00 for January, but the ledgers add up to 3288.50.';
    let looks = 0;
    const { d, prompts } = deps({
      turns: [{ text: 'Wrote the report.' }, { text: 'Which folder?', ask: 'What is the full path to your folder?' }, { text: 'Fixed January.', evidence: 'January 3288.50' }],
      verdicts: [{ met: true, reason: 'all right' }],
      answers: ['The trial folder'],
    });
    d.facts = async () => { looks += 1; return looks < 3 ? { ok: false, problems: [wrong], quotes: [] } : { ok: true, problems: [], quotes: [] }; };
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(state.ended).toBe('met');
    expect(prompts[0]).not.toContain('worked out');
    for (const prompt of prompts.slice(1)) {
      expect(prompt).toContain(wrong);
      expect(prompt).toContain('Fix each of these first');
    }
    expect(prompts[1]!.split(wrong)).toHaveLength(2);
    expect(state.filesSay).toBeUndefined();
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

  it('counts the files code has just read as shown, so a finished goal is not sent back for saying the same again', async () => {
    const { d } = deps({ turns: [{ text: 'All 120 are written, as I showed before.' }], verdicts: [{ met: true, reason: 'the files show it' }] });
    d.facts = async () => ({ ok: true, problems: [], quotes: ['120 of 120 files have exactly these lines'], checked: ['120 ledgers'] });
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(state.ended).toBe('met');
    expect(state.turns).toBe(1);
  });

  it('notices that nothing is ever shown: it asks for a look with a tool, changes approach, then asks the person', async () => {
    const { d, prompts, waiting } = deps({
      turns: Array.from({ length: 12 }, () => ({ text: 'Done.' })),
      verdicts: Array.from({ length: 12 }, () => ({ met: true, reason: 'says done' })),
      maxTurns: 12,
    });
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(prompts[1]).toContain('with a tool in this turn');
    expect(prompts.some((prompt) => prompt.includes('Change your approach'))).toBe(true);
    expect(waiting).toHaveLength(1);
    expect(state.ended).toBe('stopped');
    expect(state.turns).toBeLessThan(10);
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

  it('waits with the question when only the person can decide, and does not judge the turn', async () => {
    const { d, judged, waiting } = deps({ turns: [{ text: 'Two sites fit.', ask: 'Which site: Ultimo or Chatswood?' }] });
    await runGoal(fresh(), d, new AbortController().signal);
    expect(waiting).toEqual(['Which site: Ultimo or Chatswood?']);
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
    // The end of a long goal, and one written over several lines, is kept whole: what is cut is never checked.
    const long = `the folder holds the notes.\n${'- Each note names its source.\n'.repeat(60)}- Every quote must be real.`;
    expect(goalFromWords(`Keep working until ${long}`)).toBe(long);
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

describe('stop, resume and waiting', () => {
  it('a stop during a turn ends that turn at once, without waiting for the model to finish', async () => {
    const controller = new AbortController();
    const { d } = deps({ turns: [] });
    d.turn = (_prompt, signal) => new Promise((resolve) => { signal.addEventListener('abort', () => resolve(null)); });
    setTimeout(() => controller.abort(), 10);
    const state = await runGoal(fresh(), d, controller.signal);
    expect(state.ended).toBe('stopped');
    expect(state.turns).toBe(0);
  });

  it('a goal cut off by a restart starts from its last finished turn, and tells the model what may have been cut off', async () => {
    const { d, prompts } = deps({ turns: [{ text: 'Done.', evidence: 'Sent: ref 9.' }], verdicts: [{ met: true, reason: 'sent' }] });
    const resumed = resumeGoalState({ condition: LINE, turns: 3, startedAt: 0, inTurn: 'sending the offer letter' });
    const state = await runGoal(resumed, d, new AbortController().signal);
    expect(state.turns).toBe(4);
    expect(state.ended).toBe('met');
    expect(prompts[0]).toContain('may have been cut off');
    expect(prompts[0]).toContain('sending the offer letter');
    expect(prompts[0]).toContain('Do not repeat');
  });

  it('needs you: it waits with its question, and the answer carries on the same goal', async () => {
    const { d, prompts, waiting } = deps({
      turns: [{ text: 'Two sites fit.', ask: 'Which site: Ultimo or Chatswood?' }, { text: 'Booked Ultimo.', evidence: 'Ref 42.' }],
      verdicts: [{ met: true, reason: 'booked' }],
      answers: ['Ultimo'],
    });
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(waiting).toEqual(['Which site: Ultimo or Chatswood?']);
    expect(prompts[1]).toContain('Ultimo');
    expect(state.ended).toBe('met');
  });

  it('a stop while it waits for an answer ends the goal', async () => {
    const controller = new AbortController();
    const { d } = deps({ turns: [{ text: 'Two sites fit.', ask: 'Which site?' }] });
    d.waitForAnswer = (signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(null)));
    setTimeout(() => controller.abort(), 10);
    const state = await runGoal(fresh(), d, controller.signal);
    expect(state.ended).toBe('stopped');
  });

  it('a long default limit is reported when reached, with a way to extend it; the person’s own limit is used when given', async () => {
    expect(goalLimitOf('Keep working until the leases are booked for 2 hours')).toEqual({ hours: 2 });
    expect(goalLimitOf('Keep working until the leases are booked for 15 turns')).toEqual({ turns: 15 });
    expect(goalLimitOf('Keep working until the leases are booked.')).toEqual({});
    const { d } = deps({ turns: [{ text: 'a' }, { text: 'b' }, { text: 'c' }], maxTurns: 200 });
    const state = await runGoal({ ...fresh(), turnBudget: 2 }, d, new AbortController().signal);
    expect(state.ended).toBe('out_of_time');
    expect(state.turns).toBe(2);
    expect(goalOutcomeWords(state)).toContain('Say “extend”');
    const more = extendGoal(state, 200);
    expect(more.turnBudget).toBe(202);
    expect(more.ended).toBeUndefined();
  });

  it('the same reason three times changes the approach; after three more it asks, and says what it tried', async () => {
    const same = { met: false, reason: 'the lease is not booked yet' };
    const { d, prompts, waiting } = deps({
      turns: Array.from({ length: 10 }, (_, index) => ({ text: `try ${index + 1}` })),
      verdicts: Array.from({ length: 10 }, () => same),
    });
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(prompts[4]).toContain('Change your approach');
    // After three more of the same, it stops to ask, and the question says what it tried.
    expect(state.turns).toBe(7);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toContain('tried');
    expect(waiting[0]).toContain('try 5');
  });
});

describe('answers from the chat', () => {
  it('an answer to a waiting goal goes to it once; with none waiting, a message is not taken for an answer', async () => {
    const { waitForGoalAnswer, answerGoal } = await import('../goal');
    expect(answerGoal('tic_answer', 'Ultimo')).toBe(false);
    const waiting = waitForGoalAnswer('tic_answer', new AbortController().signal);
    expect(answerGoal('tic_answer', 'Ultimo')).toBe(true);
    expect(await waiting).toBe('Ultimo');
    expect(answerGoal('tic_answer', 'again')).toBe(false);
  });
});

describe('extend', () => {
  it('"extend" carries on a goal that stopped at its limit, and is not taken as a message to the model otherwise', async () => {
    const { jobWords, answerJobWords, setGoalExtender } = await import('../jobWords');
    expect(jobWords('extend')).toEqual({ kind: 'extend' });
    expect(jobWords('Extend the goal')).toEqual({ kind: 'extend' });
    setGoalExtender(async (ticId) => `extended ${ticId}`);
    expect(await answerJobWords('tic_extend', { kind: 'extend' })).toBe('extended tic_extend');
    setGoalExtender(null);
    expect(await answerJobWords('tic_extend', { kind: 'extend' })).toBeNull();
  });
});

describe('from the app: keep working until', () => {
  it('a goal typed in the app starts the goal, and the reply is written in the thread without a model turn', async () => {
    const { firstTic, readThread } = await import('../store');
    const { say } = await import('../service');
    const { setGoalStarter } = await import('../jobWords');
    const tic = await firstTic();
    const asked: string[] = [];
    setGoalStarter(async (_ticId, condition) => { asked.push(condition); return { refused: 'No local model is ready, so this goal cannot run on private words.' }; });
    try {
      await say(tic.id, 'Keep working until the leases are booked.', 'mac');
      expect(asked).toEqual(['the leases are booked.']);
      const thread = await readThread(tic.id);
      expect(thread.some((entry) => entry.role === 'you' && entry.text === 'Keep working until the leases are booked.')).toBe(true);
      expect(thread.some((entry) => entry.role === 'tic' && entry.text.includes('No local model is ready'))).toBe(true);
    } finally {
      setGoalStarter(null);
    }
  });
});

describe('a turn that left an action waiting for a yes', () => {
  const card = { id: 'ap_1', preview: 'Run the script build.py in the project Ledgers' };
  const never = (signal: AbortSignal) => new Promise<null>((resolve) => { signal.addEventListener('abort', () => resolve(null), { once: true }); });
  function waitingGoal(end: CardEnd) {
    const { d, prompts, saves, waiting } = deps({ turns: [{ text: 'A yes is needed.' }, { text: 'Leases booked.', evidence: 'booked' }], verdicts: [{ met: true, reason: 'Booked.' }] });
    const asked: Array<{ id: string; restarted: boolean }> = [];
    let first = true;
    const goalDeps: GoalDeps = {
      ...d,
      turn: async (prompt, signal) => { const result = await d.turn(prompt, signal); if (first && result) { first = false; return { ...result, card }; } return result; },
      waitForAnswer: never,
      waitForCard: async (id, _signal, restarted) => { asked.push({ id, restarted }); return end; },
    };
    return { goalDeps, prompts, saves, waiting, asked };
  }

  it('waits for the answer, says what it waits for, and carries on by itself', async () => {
    const { goalDeps, prompts, saves, waiting, asked } = waitingGoal('done');
    const state = await runGoal(fresh(), goalDeps, new AbortController().signal);
    expect(state.ended).toBe('met');
    expect(asked).toEqual([{ id: 'ap_1', restarted: false }]);
    expect(waiting[0]).toContain('Run the script build.py');
    expect(saves.some((saved) => saved.card?.id === 'ap_1')).toBe(true);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('The person said yes, and it was done');
  });

  it('a no is passed on as a no', async () => {
    const { goalDeps, prompts } = waitingGoal('declined');
    await runGoal(fresh(), goalDeps, new AbortController().signal);
    expect(prompts[1]).toContain('The person said no. Do not do it');
  });

  it('still waits for the same card after a restart, before it does anything else', async () => {
    const { goalDeps, prompts, asked } = waitingGoal('unknown');
    await runGoal(fresh({ turns: 3, card }), goalDeps, new AbortController().signal);
    expect(asked[0]).toEqual({ id: 'ap_1', restarted: true });
    expect(prompts[0]).toContain('Check what happened before doing it again');
  });

  it('what the person writes instead counts as the answer', async () => {
    const { goalDeps, prompts } = waitingGoal('done');
    await runGoal(fresh(), { ...goalDeps, waitForAnswer: async () => 'Write the files yourself', waitForCard: (_id, signal) => never(signal) }, new AbortController().signal);
    expect(prompts[1]).toContain('Write the files yourself');
  });

  it('Stop ends the wait', async () => {
    const { goalDeps } = waitingGoal('done');
    const stop = new AbortController();
    const running = runGoal(fresh(), { ...goalDeps, waitForCard: (_id, signal) => never(signal), waiting: () => { setTimeout(() => stop.abort(), 5); } }, stop.signal);
    expect((await running).ended).toBe('stopped');
  });
});
