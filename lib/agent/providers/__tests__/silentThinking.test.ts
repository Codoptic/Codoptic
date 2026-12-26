import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FreeRouterProvider } from '../freerouter';
import type { ChatWithToolsStreamEvent } from '../types';

// re-bench after-a (25 Dec 2026): a rebuild scored 0 because four requests in a row ran to the gateway's 278 s limit with
// nothing sent, while the model thought out of sight. That took 20 of its 30 minutes.

const MODEL = 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b';
const sse = (chunks: unknown[]) =>
  new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
const answer = () => sse([{ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }]);
/** The gateway accepts the request and sends nothing until the caller gives up. */
const hang = (signal: AbortSignal) => new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));

let sent: Array<{ model: string; reasoning_effort?: string }>;
const collect = async (thinking?: 'off' | 'on', signal?: AbortSignal, silentThinkingMs?: number) => {
  const events: ChatWithToolsStreamEvent[] = [];
  const stream = new FreeRouterProvider({ apiKey: 'k1' }).chatWithToolsStream({ model: MODEL, messages: [{ role: 'user', content: 'hi' }], tools: [], thinking, signal, silentThinkingMs });
  for await (const event of stream) events.push(event);
  return events;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('FREE_ROUTER_API_KEY', '');
  // Thinking is off from the start unless a person turns it on; this is what guards them then.
  vi.stubEnv('NEMOTRON_THINKING', 'on');
  sent = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a model that thinks out of sight for too long', () => {
  const stub = (first: (signal: AbortSignal) => Promise<Response>) => vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return sent.length === 1 ? first(init.signal!) : answer();
  }));

  it('is asked again, as the same model and with thinking off, after two silent minutes', async () => {
    stub(hang);
    const done = collect();
    await vi.advanceTimersByTimeAsync(119_000);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    const events = await done;
    expect(sent.map((body) => [body.model, body.reasoning_effort])).toEqual([[MODEL, undefined], [MODEL, 'minimal']]);
    expect(events.find((event) => event.type === 'attempt')).toMatchObject({ attempt: { outcome: 'stalled', thinkingOff: true } });
    expect(events.at(-1)).toMatchObject({ type: 'final', turn: { text: 'done' } });
  });

  it('thinks when the person asked for it, and gives up on one silent reply only after the time given', async () => {
    vi.stubEnv('NEMOTRON_THINKING', '');
    stub(hang);
    const done = collect('on', undefined, 110_000);
    await vi.advanceTimersByTimeAsync(109_000);
    expect(sent.map((body) => body.reasoning_effort)).toEqual([undefined]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await done).at(-1)).toMatchObject({ type: 'final', turn: { text: 'done' } });
    expect(sent.map((body) => body.reasoning_effort)).toEqual([undefined, 'minimal']);
  });

  it('does not think at all unless the person turned it on', async () => {
    vi.stubEnv('NEMOTRON_THINKING', '');
    stub(async () => answer());
    await collect();
    expect(sent.map((body) => body.reasoning_effort)).toEqual(['minimal']);
  });

  it('is asked again without the switch when the gateway refuses it, streamed or not', async () => {
    vi.stubEnv('NEMOTRON_THINKING', '');
    const refusal = async () => new Response(JSON.stringify({ error: { message: 'The selected model does not support one or more requested capabilities', code: 'unsupported_capability' } }), { status: 400 });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return sent.length === 1 ? refusal() : new Response(JSON.stringify({ choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] }), { status: 200 });
    }));
    const turn = await new FreeRouterProvider({ apiKey: 'k1' }).chatWithTools({ model: MODEL, messages: [{ role: 'user', content: 'hi' }], tools: [] });
    expect(turn.text).toBe('done');
    expect(sent.map((body) => body.reasoning_effort)).toEqual(['minimal', undefined]);
  });

  it('is left alone when thinking is already off', async () => {
    const abort = new AbortController();
    stub(hang);
    const done = collect('off', abort.signal).catch((error: Error) => error.name);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(sent).toHaveLength(1);
    abort.abort();
    expect(await done).toBe('AbortError');
  });

  it('does not take a person pressing Stop for silence', async () => {
    const abort = new AbortController();
    stub(hang);
    const done = collect(undefined, abort.signal).catch((error: Error) => error.name);
    await vi.advanceTimersByTimeAsync(5_000);
    abort.abort();
    expect(await done).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(200_000);
    expect(sent).toHaveLength(1);
  });
});

describe('a gateway that fails only after minutes', () => {
  it('is not asked again on its next key', async () => {
    vi.stubEnv('FREE_ROUTER_API_KEY', 'k2');
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      await new Promise((resolve) => setTimeout(resolve, 118_000));
      vi.setSystemTime(Date.now() + 160_000);
      return new Response('{"error":{"message":"upstream"}}', { status: 502 });
    }));
    const provider = new FreeRouterProvider({ apiKey: 'k1' });
    const run = (async () => { for await (const _event of provider.chatWithToolsStream({ model: 'fr-fast', messages: [{ role: 'user', content: 'hi' }], tools: [] })) void _event; })().catch((error: { status?: number }) => error.status);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(await run).toBe(502);
    expect(sent).toHaveLength(1);
  });
});
