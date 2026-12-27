import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/analytics/record', () => ({
  recordModelReply: () => {
    throw new Error('the record is broken');
  },
  recordServiceUse: () => {
    throw new Error('the record is broken');
  },
  tokensFromChars: (chars: number) => Math.ceil(chars / 4),
}));

import { chatTurnWithToolsStream, setLiveTurnForTests, type ChatWithToolsStreamEvent } from '@/lib/agent/providers';

describe('a broken usage record', () => {
  it('does not stop a model reply from reaching the run', async () => {
    setLiveTurnForTests(async function* () {
      yield { type: 'final', turn: { text: 'the answer', toolCalls: [], stopReason: 'end_turn' } };
    });
    const events: ChatWithToolsStreamEvent[] = [];
    try {
      for await (const event of chatTurnWithToolsStream({ id: 'openai', model: 'm', apiKey: '' }, [{ role: 'user', content: 'hi' }], [], { usage: { kind: 'chat' } })) {
        events.push(event);
      }
    } finally {
      setLiveTurnForTests(null);
    }
    expect(events.at(-1)).toMatchObject({ type: 'final', turn: { text: 'the answer' } });
  });
});
