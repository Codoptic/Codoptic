// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { OpenAIProvider } from '../openai';
import type { AssistantTurn, ChatWithToolsParams } from '../types';

function providerWith(chunks: unknown[], seen: { body?: Record<string, unknown> }): OpenAIProvider {
  const provider = new OpenAIProvider({ apiKey: 'test-key' } as never);
  (provider as unknown as { client: unknown }).client = {
    chat: {
      completions: {
        create: async (body: Record<string, unknown>) => {
          seen.body = body;
          return (async function* () {
            for (const chunk of chunks) yield chunk;
          })();
        },
      },
    },
  };
  return provider;
}

const params: ChatWithToolsParams = { model: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [] };

async function finalTurn(provider: OpenAIProvider): Promise<AssistantTurn> {
  let turn: AssistantTurn | undefined;
  for await (const event of provider.chatWithToolsStream(params)) if (event.type === 'final') turn = event.turn;
  if (!turn) throw new Error('no final turn');
  return turn;
}

describe('OpenAIProvider streaming (SDK path)', () => {
  it('asks for usage and returns the real token counts from the trailing usage chunk', async () => {
    const seen: { body?: Record<string, unknown> } = {};
    const provider = providerWith(
      [
        { choices: [{ delta: { content: 'ok' }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 34, total_tokens: 1234 } },
      ],
      seen,
    );
    const turn = await finalTurn(provider);
    expect(seen.body?.stream_options).toEqual({ include_usage: true });
    expect(turn.text).toBe('ok');
    expect(turn.usage).toEqual({ promptTokens: 1200, completionTokens: 34, totalTokens: 1234 });
  });

  it('does not report a half-streamed tool call as runnable', async () => {
    const provider = providerWith(
      [
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'edit_file', arguments: '{"edits":[{"path":"a' } }] }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: null }] },
      ],
      {},
    );
    const turn = await finalTurn(provider);
    expect(turn.stopReason).toBe('max_tokens');
  });
});
