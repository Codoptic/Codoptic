import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ next: vi.fn(async () => ({ ok: true, runId: 'run:2' })) }));
vi.mock('@/lib/code-space/runtime/runIndex', async (original) => ({ ...(await original<object>()), readRunRecord: async (id: string) => (id === 'run:1' ? { runId: 'run:1', sessionId: 's1', projectRoot: '/p' } : null) }));
vi.mock('@/lib/code-space/runtime/sessionContinuation', async (original) => ({ ...(await original<object>()), continueSession: m.next }));
const { answerQuestion, readContinuation, saveContinuation } = await import('@/lib/code-space/runtime/sessionContinuation');
const { formatClarificationAnswers } = await import('@/lib/code-space/clarificationAnswers');
const { ActSchema, act } = await import('../actions');

const questions = [
  { id: 'q1', header: 'Store', question: 'Which store?', choices: ['Redis', 'SQLite'] },
  { id: 'q2', question: 'Which checks?', choices: ['Lint', 'Tests'], allowMultiple: true },
];
const request = { sessionId: 's1', projectName: 'p', projectRoot: '/p', mode: 'code', providerId: 'freerouter', messages: [{ role: 'user', content: 'x' }] } as never;
const send = (answers: unknown[]) => act(ActSchema.parse({ do: 'answers', requestId: 'request-12345678', runId: 'run:1', answers }), null);
const saved = async () => (await readContinuation('s1', 'run:1'))!;

describe('all answers at once', () => {
  beforeEach(async () => { m.next.mockClear(); await saveContinuation('run:1', request, questions); });

  it('keeps every answer and starts the run once', async () => {
    expect(await send([{ questionId: 'q1', picks: ['Redis'] }, { questionId: 'q2', picks: ['Lint', 'Tests'], text: 'and types' }])).toMatchObject({ ok: true, runId: 'run:2' });
    expect((await saved()).answers).toEqual({ q1: ['Redis'], q2: ['Lint', 'Tests', 'Other: and types'] });
    expect((await saved()).questions[0]?.header).toBe('Store');
    expect(m.next).toHaveBeenCalledTimes(1);
  });

  it('replaces one given earlier, and says a passed one is left to the agent', async () => {
    await answerQuestion('s1', 'run:1', 'q1', ['SQLite']);
    expect(await send([{ questionId: 'q1', picks: ['Redis'] }, { questionId: 'q2', picks: [] }])).toMatchObject({ ok: true });
    const { answers } = await saved();
    expect(answers).toEqual({ q1: ['Redis'], q2: [] });
    expect(formatClarificationAnswers(questions, answers)).toContain('left to you');
  });

  it('refuses a missing question, an unknown choice or two choices for one, and starts nothing', async () => {
    expect(await send([{ questionId: 'q1', picks: ['Redis'] }])).toMatchObject({ ok: false });
    expect(await send([{ questionId: 'q1', picks: ['Mongo'] }, { questionId: 'q2', picks: [] }])).toMatchObject({ ok: false });
    expect(await send([{ questionId: 'q1', picks: ['Redis', 'SQLite'] }, { questionId: 'q2', picks: [] }])).toMatchObject({ ok: false });
    expect(m.next).not.toHaveBeenCalled();
    expect((await saved()).answers).toEqual({});
  });
});
