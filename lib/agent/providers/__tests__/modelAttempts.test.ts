import { afterEach, describe, expect, it, vi } from 'vitest';
import { FallbackProvider, resetFallbackBreakers } from '../fallback';
import { NvidiaProvider } from '../nvidia';
import { OpenRouterProvider } from '../openrouter';
import type { ChatWithToolsStreamEvent } from '../types';

// The run log: every request to a model is recorded with how it ended, so a slow or failed run can be explained afterwards.

const sse = (chunks: unknown[]) =>
  new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
const params = { model: 'a/b', messages: [{ role: 'user' as const, content: 'hi' }], tools: [] };
const collect = async (stream: AsyncIterable<ChatWithToolsStreamEvent>) => {
  const events: ChatWithToolsStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events.flatMap((event) => (event.type === 'attempt' ? [event.attempt] : []));
};

afterEach(() => {
  vi.unstubAllGlobals();
  resetFallbackBreakers();
});

describe('model attempts', () => {
  it('names the model that answered when the gateway chose another', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sse([{ model: 'real/model', choices: [{ delta: { content: 'hello' }, finish_reason: 'stop' }] }])));
    expect(await collect(new OpenRouterProvider({ apiKey: 'k1' }).chatWithToolsStream!(params))).toEqual([
      { provider: 'openrouter', model: 'a/b', servedBy: 'real/model', outcome: 'answered', ms: expect.any(Number) },
    ]);
  });

  it('records the failed attempt and the one that replaced it', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"bad gateway"}}', { status: 502 }))
      .mockResolvedValue(sse([{ choices: [{ delta: { content: 'hello' }, finish_reason: 'stop' }] }])));
    const provider = new FallbackProvider(
      { provider: new OpenRouterProvider({ apiKey: 'k1' }), mapModel: (model) => model },
      { provider: new NvidiaProvider({ apiKey: 'k2' }), mapModel: () => 'nim/model' },
    );
    expect(await collect(provider.chatWithToolsStream(params))).toMatchObject([
      { provider: 'openrouter', model: 'a/b', outcome: 'failed', status: 502 },
      { provider: 'nvidia', model: 'nim/model', outcome: 'answered' },
    ]);
  });
});
