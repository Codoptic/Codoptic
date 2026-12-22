import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderId } from '../types';
import { OpenAICompatibleProvider } from '../openaiCompatibleProvider';

// Re-bench sys7: once FreeRouter refused Nemotron Ultra, every later turn of the run still posted
// "cannot serve ... trying fr-code", one status line per turn.

class LadderProvider extends OpenAICompatibleProvider {
  id = 'freerouter' as ProviderId;
  constructor() {
    super({ apiKey: 'test-key' }, 'https://gateway.test/v1', { modelLadder: (model) => ['preferred', model], rungFailover: true, streamIdleTimeoutMs: 5_000 });
  }
}

function sse(text: string): Response {
  const chunk = JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }] });
  return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a ladder rung refused on every key', () => {
  it('is reported once, then passed over without a call or a status line', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const model = JSON.parse(String(init.body)).model as string;
      asked.push(model);
      if (model === 'preferred') {
        return new Response(JSON.stringify({ error: { message: 'No eligible upstream model is currently available', code: 'rate_limit_exceeded' } }), { status: 429 });
      }
      return sse('ok');
    }));
    const provider = new LadderProvider();
    const statuses: string[] = [];
    for (let turn = 0; turn < 3; turn++) {
      for await (const event of provider.chatWithToolsStream({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }], tools: [] })) {
        if (event.type === 'status') statuses.push(event.message);
      }
    }
    expect(asked.filter((model) => model === 'preferred')).toHaveLength(1);
    expect(asked.filter((model) => model === 'fr-code')).toHaveLength(3);
    expect(statuses.filter((message) => /cannot serve preferred/.test(message))).toHaveLength(1);
  });
});
