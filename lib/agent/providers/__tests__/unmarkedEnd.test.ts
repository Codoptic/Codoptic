import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyPools } from '@/lib/agent/providers/keyPool';
import { OpenAICompatibleProvider, resetUnmarkedEndMemory } from '@/lib/agent/providers/openaiCompatibleProvider';
import type { ChatWithToolsStreamEvent } from '@/lib/agent/providers/types';

// A stream that ends cleanly with neither a finish_reason nor [DONE]: some local servers close every reply this way.
const KEY_ENVS = ['DEEPSEEK_API_KEY_1'];
const messages = [{ role: 'user', content: 'hi' }] as never;
const frame = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
const bareText = (text: string) => [frame({ choices: [{ delta: { content: text } }] })];
const markedAnswer = (text: string) => [frame({ choices: [{ delta: { content: text } }] }), frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }), 'data: [DONE]\n\n'];
const bareToolCallCutOff = () => [frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"path":"REA' } }] } }] })];

function sse(frames: string[]) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** Each request gets the next reply in the list; the last one repeats. */
function replies(list: string[][]) {
  let sent = 0;
  const fetch = vi.fn(async () => {
    const frames = list[Math.min(sent, list.length - 1)] ?? [];
    sent += 1;
    return sse(frames);
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

/** Advances virtual time until the call settles, so provider-level retry waits do not stall the test. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  const tracked = promise.finally(() => (done = true));
  // Handled here too: the failure may come before the caller awaits it.
  tracked.catch(() => undefined);
  for (let i = 0; i < 2_000 && !done; i += 1) {
    await vi.advanceTimersByTimeAsync(60_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return tracked;
}

function provider(base: string) {
  return new (class extends OpenAICompatibleProvider {
    readonly id = 'deepseek' as never;
    readonly name = 'Unmarked';
  })({ apiKey: 'sk-unmarked' }, base, { poolId: 'deepseek' } as never);
}

async function call(base: string) {
  const events: ChatWithToolsStreamEvent[] = [];
  const stream = provider(base).chatWithToolsStream({ model: 'm', messages, tools: [] } as never);
  for await (const event of stream) events.push(event);
  return events;
}

beforeEach(() => {
  KEY_ENVS.forEach((name) => (process.env[name] = 'sk-unmarked-1'));
  resetKeyPools();
  resetUnmarkedEndMemory();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  KEY_ENVS.forEach((name) => delete process.env[name]);
  resetKeyPools();
  resetUnmarkedEndMemory();
});

describe('a server that never sends an end mark', () => {
  it('a text reply cut off the same way on two tries is accepted on the second, and the base is remembered', async () => {
    const fetch = replies([bareText('The answer is here.'), bareText('The answer is here.')]);
    // The first cut reaches the caller, which asks again (the loop's next try).
    await expect(settle(call('https://bare.invalid/v1'))).rejects.toMatchObject({ dropped: true });
    const second = await settle(call('https://bare.invalid/v1'));
    expect(second.at(-1)).toMatchObject({ type: 'final', turn: { text: 'The answer is here.', stopReason: 'end_turn' } });
    expect(fetch).toHaveBeenCalledTimes(2);

    // Remembered for this base in this process: the next reply is accepted at its first try.
    fetch.mockClear();
    const third = await settle(call('https://bare.invalid/v1'));
    expect(third.at(-1)).toMatchObject({ type: 'final', turn: { text: 'The answer is here.' } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a tool call cut off mid-arguments is never accepted, even when it happens on two tries', async () => {
    replies([bareToolCallCutOff(), bareToolCallCutOff()]);
    await expect(settle(call('https://bare.invalid/v1'))).rejects.toMatchObject({ dropped: true });
    await expect(settle(call('https://bare.invalid/v1'))).rejects.toMatchObject({ dropped: true });
  });

  it('a server that sends its marks but drops now and then is never remembered as sending none', async () => {
    const fetch = replies([bareText('Partial'), markedAnswer('Full answer.'), bareText('Partial'), markedAnswer('Full answer.')]);
    await expect(settle(call('https://marks.invalid/v1'))).rejects.toMatchObject({ dropped: true });
    const marked = await settle(call('https://marks.invalid/v1'));
    expect(marked.at(-1)).toMatchObject({ type: 'final', turn: { text: 'Full answer.', stopReason: 'end_turn' } });
    // The next drop is a single drop again: raised, not accepted on the strength of the earlier one.
    await expect(settle(call('https://marks.invalid/v1'))).rejects.toMatchObject({ dropped: true });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
