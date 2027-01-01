import { beforeEach, describe, expect, it, vi } from 'vitest';

// C12: the judge is asked blind and an unclear reply is not judged.
const sent: Array<{ messages: Array<{ role: string; content: string }> }> = [];
let reply: { text: string; toolCalls: Array<{ name: string; input?: unknown }> } = { text: '', toolCalls: [] };

vi.mock('@/lib/agent/providers', () => ({
  chatTurnWithTools: vi.fn(async (_session: unknown, messages: Array<{ role: string; content: string }>) => {
    sent.push({ messages });
    return reply;
  }),
}));

const { modelJudge } = await import('../judge');
const model = { providerId: 'freerouter' as const, model: 'free-model', apiKey: 'k' };
const signal = new AbortController().signal;

beforeEach(() => {
  sent.length = 0;
});

describe('C12: the judge', () => {
  it('a passing reply is a pass, and a failing one a fail', async () => {
    reply = { text: '', toolCalls: [{ name: 'record_judgement', input: { passed: true } }] };
    expect(await modelJudge(model)('Says hello', 'Hello there', signal)).toBe(true);
    reply = { text: '', toolCalls: [{ name: 'record_judgement', input: { passed: false } }] };
    expect(await modelJudge(model)('Says hello', 'Goodbye', signal)).toBe(false);
  });

  it('a reply it cannot read is not judged (null), neither pass nor fail', async () => {
    reply = { text: 'I am not sure what to say', toolCalls: [] };
    expect(await modelJudge(model)('Says hello', 'Hello', signal)).toBeNull();
  });

  it('the judge sees the expected result and the answer only, never which version wrote it', async () => {
    reply = { text: '', toolCalls: [{ name: 'record_judgement', input: { passed: true } }] };
    await modelJudge(model)('Says hello', 'Hello there', signal);
    const user = sent.at(-1)!.messages.find((message) => message.role === 'user')!.content;
    expect(user).toContain('Says hello');
    expect(user).toContain('Hello there');
    expect(user).not.toMatch(/baseline|candidate|before|changed version|version/i);
  });
});
