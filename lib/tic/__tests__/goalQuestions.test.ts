// @vitest-environment node
/**
 * A goal's question is routed by code before it reaches the person: a question the files answer, or one already decided, is
 * answered and the goal goes on; a question about money, sending, deleting or private words still waits for the person, once.
 */
import { describe, expect, it } from 'vitest';
import { runGoal, type GoalDeps, type GoalState } from '../goal';
import { routeQuestion } from '../goalQuestions';

const LINE = 'trial/ledgers holds one hundred and twenty ledgers, and trial/report.md has a grand total equal to the sum of the totals.';

describe('a yes to one risky thing', () => {
  const decided = [{ question: 'Should I delete the old ledgers folder now?', answer: 'Yes' }];
  it('is not a yes to another one in nearly the same words', () => {
    expect(routeQuestion('Should I delete the new ledgers folder now?', { decided })).toEqual({ kind: 'person' });
  });
  it('still answers the very same question', () => {
    expect(routeQuestion('Should I delete the old ledgers folder now', { decided })).toMatchObject({ kind: 'decided', answer: 'Yes' });
  });
});

describe('routeQuestion', () => {
  it('answers from the files when the finish line facts already say it', () => {
    const route = routeQuestion('What should the Grand Total be?', {
      decided: [],
      facts: { ok: true, problems: [], quotes: ['trial/report.md: Grand Total 1,234.50', 'trial/report.md: 12 monthly rows'] },
    });
    expect(route.kind).toBe('decided');
    expect(route.kind === 'decided' && route.answer).toContain('Grand Total');
  });

  it('does not ask the same question again: a near-repeat takes the answer already decided', () => {
    const route = routeQuestion('Should the grand total of the report be the sum of the totals?', {
      decided: [{ question: 'Should the grand total be the sum of the totals?', answer: 'Yes, the sum of the totals.' }],
    });
    expect(route).toEqual({ kind: 'decided', answer: 'Yes, the sum of the totals.', why: 'decided earlier' });
  });

  it('sends money, sending, deleting and private words to the person', () => {
    expect(routeQuestion('May I send the report to the client by email?', { decided: [] }).kind).toBe('person');
    expect(routeQuestion('Delete the old ledgers first?', { decided: [] }).kind).toBe('person');
    expect(routeQuestion('Can I use the bank account details from your mail?', { decided: [] }).kind).toBe('person');
  });

  it('a real choice the finish line leaves open goes to the person', () => {
    expect(routeQuestion('Which site: Ultimo or Chatswood?', { decided: [] }).kind).toBe('person');
  });

  it('a question inside the goal, with no real choice in it, is decided by Tic and the goal goes on', () => {
    expect(routeQuestion('Should the month column use three letters?', { decided: [] })).toEqual({ kind: 'self', why: 'inside the finish line' });
  });
});

function deps(turns: Array<{ text: string; evidence?: string; ask?: string }>, extra: Partial<GoalDeps> = {}) {
  const prompts: string[] = [];
  const waiting: string[] = [];
  const decided: string[] = [];
  const queue = [...turns];
  let clock = 0;
  const d: GoalDeps = {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    waitForAnswer: async () => 'Yes, send it.',
    waiting: (question) => { waiting.push(question); },
    decided: (line) => { decided.push(line); },
    turn: async (prompt) => {
      prompts.push(prompt);
      const next = queue.shift() ?? { text: 'Done.', evidence: 'Shown.' };
      return { text: next.text, evidence: next.evidence ?? '', ask: next.ask };
    },
    judge: async () => ({ met: true, reason: 'checked' }),
    save: async () => undefined,
    maxTurns: 10,
    maxMs: 60 * 60_000,
    ...extra,
  };
  return { d, prompts, waiting, decided };
}

const fresh = (overrides: Partial<GoalState> = {}): GoalState => ({ condition: LINE, turns: 0, startedAt: 0, ...overrides });

describe('an offer to hand the work back', () => {
  it('is settled by Tic, because checking its own work is not a choice for the person', () => {
    expect(routeQuestion('Do you want me to write a script to verify all 120 ledgers, or would you like to handle this check yourself?', { decided: [] }).kind).toBe('self');
  });

  it('still asks when it is about sending or deleting, or is a real choice', () => {
    expect(routeQuestion('Should I send the report, or do you want to send it yourself?', { decided: [] }).kind).toBe('person');
    expect(routeQuestion('Do you want the report by month or by region?', { decided: [] }).kind).toBe('person');
  });
});

describe('runGoal and the questions a turn asks', () => {
  it('a question the files answer does not stop the goal, and the answer is kept for the next turn', async () => {
    const { d, prompts, waiting, decided } = deps(
      [{ text: 'Totals differ.', ask: 'What is the Grand Total?' }, { text: 'Checked.', evidence: 'Total 10.00.' }],
      { facts: async () => ({ ok: true, problems: [], quotes: ['trial/report.md: Grand Total 10.00'] }) },
    );
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(waiting).toEqual([]);
    expect(decided).toHaveLength(1);
    expect(state.decided?.[0]?.question).toBe('What is the Grand Total?');
    expect(prompts[1]).toContain('Already decided');
    expect(state.ended).toBe('met');
  });

  it('a repeated question is answered from the decided list, and the person is not asked again', async () => {
    const { d, waiting } = deps(
      [
        { text: 'Totals?', ask: 'Should the grand total be the sum of the totals?' },
        { text: 'Again.', ask: 'Should the grand total equal the sum of the totals?' },
        { text: 'Done.', evidence: 'Shown.' },
      ],
    );
    d.waitForAnswer = async () => 'Yes.';
    const state = await runGoal(fresh({ decided: [{ question: 'Should the grand total be the sum of the totals?', answer: 'Yes.' }] }), d, new AbortController().signal);
    expect(waiting).toEqual([]);
    expect(state.ended).toBe('met');
  });

  it('a question about sending waits for the person once, and the answer is kept in the goal state', async () => {
    const { d, waiting } = deps([{ text: 'Ready.', ask: 'May I send the report by email?' }, { text: 'Sent.', evidence: 'Sent.' }]);
    const state = await runGoal(fresh(), d, new AbortController().signal);
    expect(waiting).toEqual(['May I send the report by email?']);
    expect(state.decided?.[0]).toEqual({ question: 'May I send the report by email?', answer: 'Yes, send it.' });
  });

  it('which of its own files to put right is not asked, when code has named the fault', () => {
    const facts = { ok: false, quotes: [], problems: ['trial/report.md gives 4500.00 for March, but the trial/ledgers ledgers for March add up to 4650.00. The totals in trial/ledgers add up to 9000.00.'] };
    const question = 'Do you want me to update the ledger files to match the report totals, or update the report to match the ledger totals?';
    expect(routeQuestion(question, { decided: [], facts })).toMatchObject({ kind: 'self' });
    // With no fault found, or about something else, or about sending, it is still the person's choice.
    expect(routeQuestion(question, { decided: [], facts: { ok: true, quotes: [], problems: [] } })).toEqual({ kind: 'person' });
    expect(routeQuestion('Do you want the table in blue or green?', { decided: [], facts })).toEqual({ kind: 'person' });
    expect(routeQuestion('Shall I email the report totals or the ledgers?', { decided: [], facts })).toEqual({ kind: 'person' });
  });
});
