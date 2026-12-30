import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { changeJudge, type Said } from '../changeAsked';

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn() }));
vi.mock('@/lib/agent/utils/provider-models', () => ({ getProviderFastModel: () => 'fast' }));
const model = vi.mocked(chatTurnWithTools);
const session = { id: 'openai', model: 'test', apiKey: '' } as never;
const say = (input: Record<string, unknown>) => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: '1', name: 'what_was_asked', input }] }) as never;
const thanks: Said[] = [{ role: 'user', content: 'Add a test.' }, { role: 'assistant', content: 'Added. Shall I fix subtract too?' }, { role: 'user', content: 'Thanks, that is all for now.' }];

describe('whether the person asked for a change', () => {
  beforeEach(() => { model.mockReset(); });

  it('is no only when two answers in a row say so, and is asked once for each run', async () => {
    model.mockResolvedValue(say({ asks_for_work: false }));
    const judge = changeJudge(session, thanks);
    expect(await judge.wanted(['calc.js'])).toBe(false);
    expect(await judge.wanted(['other.js'])).toBe(false);
    expect(model).toHaveBeenCalledTimes(2);
  });

  it('is yes when the second look disagrees', async () => {
    model.mockResolvedValueOnce(say({ asks_for_work: false })).mockResolvedValueOnce(say({ asks_for_work: true }));
    expect(await changeJudge(session, thanks).wanted(['calc.js'])).toBe(true);
  });

  it('costs one short call when work was asked for', async () => {
    model.mockResolvedValue(say({ asks_for_work: true }));
    expect(await changeJudge(session, thanks).wanted(['calc.js'])).toBe(true);
    expect(model).toHaveBeenCalledTimes(1);
  });

  it('lets the work go on when the model is out, says nothing usable, or answers in words', async () => {
    model.mockRejectedValue(new Error('429'));
    expect(await changeJudge(session, thanks).wanted(['calc.js'])).toBe(true);
    model.mockReset(); model.mockResolvedValue(say({}));
    expect(await changeJudge(session, thanks).wanted(['calc.js'])).toBe(true);
    model.mockReset(); model.mockResolvedValue({ text: 'No.', stopReason: 'end_turn', toolCalls: [] } as never);
    expect(await changeJudge(session, thanks).wanted(['calc.js'])).toBe(true);
  });

  it('asks the fast model when the run\'s own cannot be reached', async () => {
    model.mockImplementation(async (used: { model: string }) => { if (used.model !== 'fast') throw new Error('404'); return say({ asks_for_work: false }); });
    expect(await changeJudge(session, thanks).wanted(['calc.js'])).toBe(false);
  });

  it('asks ahead of time once, and the edit uses that answer', async () => {
    model.mockResolvedValue(say({ asks_for_work: true }));
    const judge = changeJudge(session, thanks);
    judge.begin(); judge.begin();
    expect(await judge.wanted(['calc.js'])).toBe(true);
    expect(model).toHaveBeenCalledTimes(1);
  });

  it('shows the judge what was said, the latest message marked, and never the project', async () => {
    model.mockResolvedValue(say({ asks_for_work: true }));
    await changeJudge(session, thanks).wanted(['calc.js']);
    const messages = model.mock.calls[0]![1] as Array<{ role: string; content: string }>;
    expect(messages[1]!.content).toContain('<person latest="true">\nThanks, that is all for now.');
    expect(messages[1]!.content).toContain('Shall I fix subtract too?');
    expect(messages[1]!.content).not.toContain('calc.js');
  });

  it('takes a reply as the answer only when no work was asked for and the reply gives it', async () => {
    for (const [asks, gives, expected] of [[false, true, true], [false, false, false], [true, true, false], [false, undefined, false]] as const) {
      model.mockReset(); model.mockResolvedValue(say({ asks_for_work: asks, reply_answers_it: gives }));
      expect(await changeJudge(session, thanks).answered('You are welcome.')).toBe(expected);
    }
  });
});
