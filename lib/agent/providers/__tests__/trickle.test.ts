import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetKeyPools } from '../keyPool';
import { OpenAICompatibleProvider } from '../openaiCompatibleProvider';
import type { ChatWithToolsStreamEvent } from '../types';

/** A reply sent one piece at a time. Real clocks, small limits. */
function pieces(content: string, count: number, everyMs: number): Response {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let sent = 0;
      timer = setInterval(() => {
        if (sent === count) {
          clearInterval(timer);
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
      }, everyMs);
    },
    cancel: () => clearInterval(timer),
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const TRICKLE = { flowingMs: 150, charsPerSecond: 200, gapMs: 60 };

class Gateway extends OpenAICompatibleProvider {
  id = 'freerouter' as const;
}

const gateway = (models: string[], trickle = TRICKLE) => new Gateway({ apiKey: 'k', endpoint: 'http://gateway.test/v1' }, 'http://gateway.test/v1', { rungFailover: true, modelLadder: () => models, trickle });

async function read(provider: Gateway, asksAgain = true): Promise<{ text: string; error?: unknown }> {
  let text = '';
  try {
    for await (const event of provider.chatWithToolsStream({ model: 'slow', messages: [{ role: 'user', content: 'hi' }], tools: [], asksAgain }) as AsyncIterable<ChatWithToolsStreamEvent>) if (event.type === 'text_delta') text += event.delta;
    return { text };
  } catch (error) {
    return { text, error };
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetKeyPools();
});

// proof-10: four replies of a rebuild took 23 of its 30 minutes, one at 5 tokens a second for 648 s.
describe('a reply that trickles', () => {
  it('is given up as a timeout, and the next try goes to the next model', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const { model } = JSON.parse(String(init.body)) as { model: string };
      asked.push(model);
      return model === 'slow' ? pieces('a', 200, 15) : pieces('a whole answer', 1, 5);
    }));
    const provider = gateway(['slow', 'quick']);
    const first = await read(provider);
    expect(first.error).toMatchObject({ timedOut: true, status: 504, trickled: true });
    expect(await read(provider)).toEqual({ text: 'a whole answer' });
    expect(asked).toEqual(['slow', 'quick']);
  });

  it('is left alone when it is quick enough, comes in held-back pieces, or nothing else can answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => pieces('twenty characters ok', 25, 15)));
    expect((await read(gateway(['slow', 'quick']))).error).toBeUndefined();
    vi.stubGlobal('fetch', vi.fn(async () => pieces('a', 5, 90)));
    expect((await read(gateway(['slow', 'quick']))).error).toBeUndefined();
    vi.stubGlobal('fetch', vi.fn(async () => pieces('a', 30, 15)));
    expect((await read(gateway(['slow']))).error).toBeUndefined();
  });

  it('is read to its end when the caller would not ask again: a slow whole answer is better than half of one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => pieces('a', 30, 15)));
    expect(await read(gateway(['slow', 'quick']), false)).toEqual({ text: 'a'.repeat(30) });
  });
});
