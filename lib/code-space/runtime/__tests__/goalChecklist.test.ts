import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { judgeGoal, askedPoints, demandAnswer } from '../goalJudge';

// The goal judge derives its checklist once per goal and keeps it, so later checks judge the same numbered items.
vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return { chatTurnWithTools };
});
const mocked = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const call = (name: string, input: Record<string, unknown>) => turn({ toolCalls: [{ id: name, name, input }] });
const session = { id: 'openai', model: 'test', apiKey: '' } as const;
const input = { condition: 'The parser handles empty input and the suite is green.', request: 'Fix the parser', summary: 'Done.', filesChanged: ['src/parser.ts'], messages: [] as ChatMessage[] };

describe('goal judge checklist', () => {
  beforeEach(() => mocked.mockReset());

  it('derives the checklist on the first check only, and numbers its items R1, R2', async () => {
    mocked
      .mockResolvedValueOnce(call('goal_checklist', { items: ['The parser handles empty input', 'The suite is green'] }))
      .mockResolvedValueOnce(call('goal_verdict', { unmet: [2], reason: 'No test run after the edit.' }));
    const first = await judgeGoal(session, input);
    expect(first).toMatchObject({ met: false, checklist: ['The parser handles empty input', 'The suite is green'] });
    expect(first?.reason).toMatch(/R2\. The suite is green/);
    expect(mocked).toHaveBeenCalledTimes(2);
  });

  it('reuses the kept checklist on a later check: no checklist call, the same items', async () => {
    mocked.mockResolvedValueOnce(call('goal_verdict', { unmet: [], reason: 'Both shown.' }));
    const later = await judgeGoal(session, { ...input, checklist: ['The parser handles empty input', 'The suite is green'] });
    expect(later).toEqual({ met: true, reason: 'Both shown.', unmet: [] });
    expect(mocked).toHaveBeenCalledTimes(1);
    const content = String((mocked.mock.calls[0]?.[1] as ChatMessage[])[1]?.content);
    expect(content).toMatch(/R1\. The parser handles empty input\nR2\. The suite is green/);
  });

  // 26 Dec 2026: "[R2, R77]" was thrown away for its shape, and the goal waited 20 minutes over a clear answer.
  it.each([
    ['[R1, R2]', false],
    [['R2'], false],
    ['2', false],
    ['[]', true],
    ['None', true],
  ])('reads the item numbers written as %j', async (unmet, met) => {
    mocked.mockReset().mockResolvedValue(call('goal_verdict', { unmet, reason: 'Seen.' }));
    expect(await judgeGoal(session, { ...input, checklist: ['a', 'b'] })).toMatchObject({ met });
  });

  it('names every item of a range and says which a separate check left open', async () => {
    mocked.mockReset().mockResolvedValue(call('goal_verdict', { unmet: 'R2-R4', reason: 'Seen.' }));
    const verdict = await judgeGoal(session, { ...input, checklist: ['a', 'b', 'c', 'd'], unsettled: ['c'] });
    expect(verdict).toMatchObject({ met: false, unmet: [2, 3, 4] });
    expect(JSON.stringify(mocked.mock.calls[0])).toContain('could not settle R3.');
  });

  it.each([['all of them'], [''], ['R9'], [undefined]])('takes %j as no answer, never as met', async (unmet) => {
    mocked.mockReset().mockResolvedValue(call('goal_verdict', { unmet, reason: 'Seen.' }));
    expect(await judgeGoal(session, { ...input, checklist: ['a', 'b'] })).toBeNull();
  });
});

describe('a point the independent check could not settle', () => {
  const session = { id: 'openai' as const, model: 'm', apiKey: '' };
  const input = { condition: 'c', request: '', summary: '', filesChanged: ['report.mjs'], messages: [], checklist: ['prints JSON', 'keeps the text output'], unsettled: ['prints JSON'] };
  // What a run really printed: text, not the JSON the judge once said it saw.
  const printed = (line: string) => 'Total: 230'.includes(line);
  const judged = async (shown: unknown) => {
    mocked.mockReset();
    mocked.mockResolvedValue(call('goal_verdict', { unmet: [], reason: 'Shown.', shown }));
    return judgeGoal(session, { ...input, printed });
  };

  it('stays unmet unless the line quoted for it was really printed', async () => {
    expect(await judged([{ item: 1, line: '{"total":230}' }])).toEqual({ met: false, unmet: [1], reason: 'No line a run printed shows R1. Run a command whose output shows it.\nNot shown yet:\n- R1. prints JSON' });
    expect((await judged(undefined))?.met).toBe(false);
    expect((await judged([{ item: 'R1', line: 'Total: 230' }]))?.met).toBe(true);
    const [, , tools] = mocked.mock.calls[0]!;
    expect(JSON.stringify(tools)).toContain('shown');
  });

  // The judge quoted real output for a point and still listed it as not shown, in 6 of 8 answers on the same evidence.
  const alone = async (answers: { line?: string; holds?: boolean; shows?: boolean; unmet?: number[]; quoted?: boolean }) => {
    mocked.mockReset();
    mocked.mockImplementation(async (...args: unknown[]) => {
      const tool = (args[2] as Array<{ name: string }>)[0]!.name;
      if (tool === 'goal_verdict') return call('goal_verdict', { unmet: answers.unmet ?? [1], reason: 'R1 is shown by Total: 230.', shown: answers.quoted === false ? [] : [{ item: 1, line: 'Total: 230' }] });
      if (tool === 'point_shown') return call('point_shown', { line: answers.line ?? 'Total: 230', holds: answers.holds ?? true });
      return call('line_shows_it', { shows_it: answers.shows ?? true });
    });
    return judgeGoal(session, { ...input, printed, proves: (line: string) => (printed(line) ? { command: 'node report.mjs', output: 'Total: 230' } : null) });
  };

  it('is looked at on its own when only such points are left, and met when a run shows it', async () => {
    expect(await alone({})).toEqual({ met: true, unmet: [], reason: 'Shown by what was run: prints JSON.' });
  });

  it('stays unmet when the judge says met and the line it quotes is about something else', async () => {
    expect(await alone({ unmet: [], shows: false })).toMatchObject({ met: false, unmet: [1], reason: expect.stringContaining('What was run does not show R1.') });
  });

  it.each([
    ['the line was never printed', { quoted: false, line: '{"total":230}' }],
    ['it does not hold', { quoted: false, holds: false }],
    ['the line is about something else', { shows: false }],
    ['another item is missing too', { unmet: [1, 2] }],
  ])('stays unmet when %s', async (_why, answers) => {
    expect((await alone(answers))?.met).toBe(false);
  });

  it('is settled by the files that are on disk, when it is about them', async () => {
    const listed = 'test/a.test.js (9 lines)\ntest/b.test.js (4 lines)';
    const verdict = async (filesOnDisk: string | undefined, shows: boolean) => {
      mocked.mockReset();
      mocked.mockImplementation(async (...args: unknown[]) => {
        const tool = (args[2] as Array<{ name: string }>)[0]!.name;
        if (tool === 'goal_verdict') return call('goal_verdict', { unmet: [1], reason: 'Nothing shows R1.', shown: [] });
        // In a long record the model looks past the list and quotes a bare count.
        if (tool === 'point_shown') return call('point_shown', { line: 'Total: 230', holds: true });
        return call('line_shows_it', { shows_it: shows && JSON.stringify(args[1]).includes('b.test.js') });
      });
      return (await judgeGoal(session, { ...input, checklist: ['tests exist for a and b'], unsettled: ['tests exist for a and b'], printed, filesOnDisk, proves: (line: string) => (line === listed ? { command: 'list', output: listed } : printed(line) ? { command: 'node report.mjs', output: 'Total: 230' } : null) }))?.met;
    };
    expect(await verdict(listed, true)).toBe(true);
    expect(await verdict(undefined, true)).toBe(false);
    expect(await verdict(listed, false)).toBe(false);
  });

  it('asks for no quote when nothing was left open', async () => {
    mocked.mockReset();
    mocked.mockResolvedValue(call('goal_verdict', { unmet: [], reason: 'Shown.' }));
    expect((await judgeGoal(session, { ...input, unsettled: undefined, printed }))?.met).toBe(true);
  });
});

describe('a sentence that only asks for a reply', () => {
  const session = { id: 'openai', model: 'test', apiKey: '' } as never;
  const input = { sentence: 'Tell me the result.', request: 'Add a store. Tell me the result.', items: ['the store exists'] };
  const answered = async (row: Record<string, unknown>) => {
    mocked.mockReset().mockResolvedValue(call('sentence_is_demand', row));
    return demandAnswer(session, input);
  };

  it('is no demand on the work, and a demand is still one when the answer leaves that out', async () => {
    expect((await answered({ must_hold: true, missing: true, only_reply: true })).mustHold).toBe(false);
    expect((await answered({ must_hold: true, missing: true, only_reply: false })).mustHold).toBe(true);
    expect((await answered({ must_hold: true, missing: true })).mustHold).toBe(true);
  });
});

describe('which unsettled points the request asks for', () => {
  const session = { id: 'openai', model: 'test', apiKey: '' } as never;
  const input = { condition: 'Fix one input.', request: '', points: [{ point: 'the input parses' }, { point: 'bare digits are minutes', words: 'Fix one input' }] };

  it('asks about each point on its own and drops those the user did not ask for', async () => {
    mocked.mockReset();
    mocked.mockImplementation(async (...args: unknown[]) => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: 't', name: 'point_asked', input: { user_asked_for_it: !JSON.stringify(args[1]).includes('bare digits') } }] }));
    expect(await askedPoints(session, input)).toEqual(['the input parses']);
    expect(mocked).toHaveBeenCalledTimes(2);
  });

  it('shows the words a point was taken from, and asks nothing about one a followed document says', async () => {
    mocked.mockReset();
    mocked.mockResolvedValue({ text: '', stopReason: 'tool_use', toolCalls: [{ id: 't', name: 'point_asked', input: { user_asked_for_it: false } }] });
    expect(await askedPoints(session, { ...input, points: [...input.points, { point: 'GET / returns 503', words: 'GET / returns 503 with the text', ofDocument: true }] })).toEqual(['GET / returns 503']);
    expect(mocked).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(mocked.mock.calls[1]![1])).toContain('taken from:\\nFix one input');
  });

  it('drops every point when no model gives an answer, since none can be shown to be asked for', async () => {
    mocked.mockReset();
    mocked.mockResolvedValue({ text: 'no idea', stopReason: 'end_turn', toolCalls: [] });
    expect(await askedPoints(session, input)).toEqual([]);
  });
});
