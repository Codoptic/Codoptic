import { afterEach, describe, expect, it, vi } from 'vitest';
import { FreeRouterProvider } from '../freerouter';
import { FallbackProvider, freeRouterToNimModel, resetFallbackBreakers } from '../fallback';
import { resetKeyPools } from '../keyPool';
import { readSseData } from '../sse';
import { resetUnmarkedEndMemory } from '../openaiCompatibleProvider';
import type { ChatWithToolsStreamEvent, Provider } from '../types';

function sseResponse(frames: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

const frame = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;

async function collect(stream: AsyncIterable<ChatWithToolsStreamEvent>): Promise<ChatWithToolsStreamEvent[]> {
  const out: ChatWithToolsStreamEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetUnmarkedEndMemory();
  resetKeyPools();
  resetFallbackBreakers();
  delete process.env.FREE_ROUTER_API_KEY_1;
  delete process.env.FREE_ROUTER_API_KEY_2;
});

describe('readSseData', () => {
  it('joins split chunks, skips heartbeats and stops at [DONE]', async () => {
    const res = sseResponse([': ping\n\n', 'data: {"a"', ':1}\n\n', 'data: [DONE]\n\n', 'data: {"late":1}\n\n']);
    const out: string[] = [];
    for await (const data of readSseData(res.body!)) out.push(data);
    expect(out).toEqual(['{"a":1}']);
  });
});

describe('FreeRouterProvider streaming', () => {
  it('gives its key back when the reader stops halfway', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([frame({ choices: [{ delta: { content: 'the same words ' } }] }), frame({ choices: [{ delta: { content: 'the same words ' } }] })])));
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    const { pool } = provider as unknown as { pool: { snapshot(): Array<{ inFlight: number }> } };
    for await (const event of provider.chatWithToolsStream!({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }], tools: [] })) {
      if (event.type === 'text_delta') break;
    }
    expect(pool.snapshot().every((slot) => slot.inFlight === 0)).toBe(true);
  });

  it('assembles text, reasoning and indexed tool-call deltas into one final turn', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          frame({ choices: [{ delta: { reasoning_content: 'thinking' } }] }),
          frame({ choices: [{ delta: { content: 'Reading ' } }] }),
          frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"pa' } }] } }] }),
          frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.ts"}' } }] } }] }),
          frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
          'data: [DONE]\n\n',
        ]),
      ),
    );
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    const events = await collect(provider.chatWithToolsStream!({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }], tools: [] }));
    expect(events.some((e) => e.type === 'reasoning_delta')).toBe(true);
    const final = events.at(-1);
    expect(final).toMatchObject({
      type: 'final',
      turn: {
        text: 'Reading ',
        stopReason: 'tool_use',
        toolCalls: [{ id: 'call_1', name: 'read_file', input: { path: 'a.ts' } }],
        usage: { totalTokens: 15 },
      },
    });
  });

  it('rotates to the next key when the first answers 429 before any output', async () => {
    process.env.FREE_ROUTER_API_KEY_1 = 'k1';
    process.env.FREE_ROUTER_API_KEY_2 = 'k2';
    const used: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const auth = (init.headers as Record<string, string>).Authorization ?? '';
        used.push(auth);
        if (auth === 'Bearer k1') return new Response('{"error":{"message":"busy"}}', { status: 429, headers: { 'retry-after': '30' } });
        return sseResponse([frame({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n']);
      }),
    );
    const provider = new FreeRouterProvider({ apiKey: '' });
    const events = await collect(provider.chatWithToolsStream!({ model: 'fr-fast', messages: [{ role: 'user', content: 'hi' }], tools: [] }));
    expect(used).toEqual(['Bearer k1', 'Bearer k2']);
    expect(events.at(-1)).toMatchObject({ type: 'final', turn: { text: 'ok' } });
  });

  it('only sends fields in the FreeRouter chat contract', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'x' }, finish_reason: 'stop' }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    await provider.chatWithTools!({
      model: 'fr-code',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ name: 't', description: 'd', inputSchema: { type: 'object', properties: {} } }],
    });
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'tool_choice', 'tools']);
    expect(body.max_tokens).toBeGreaterThanOrEqual(1024);
  });
});

describe('FallbackProvider', () => {
  const stub = (id: 'freerouter' | 'nvidia', impl: Partial<Provider>): Provider => ({
    id,
    validate: async () => ({ ok: true }),
    chat: async () => 'unused',
    ...impl,
  });

  it('moves to the fallback with a mapped model when the primary is saturated', async () => {
    const fallbackChat = vi.fn(async () => 'from nim');
    const chain = new FallbackProvider(
      { provider: stub('freerouter', { chat: async () => Promise.reject(Object.assign(new Error('503'), { status: 503 })) }), mapModel: (m) => m },
      { provider: stub('nvidia', { chat: fallbackChat }), mapModel: (m) => freeRouterToNimModel(m, {}) },
    );
    await expect(chain.chat({ model: 'fr-fast', messages: [] })).resolves.toBe('from nim');
    expect(fallbackChat).toHaveBeenCalledWith(expect.objectContaining({ model: 'nvidia/nemotron-3.5-lightning-30b-a3b' }));
  });

  it('does not fall back on a caller error', async () => {
    const fallbackChat = vi.fn(async () => 'from nim');
    const chain = new FallbackProvider(
      { provider: stub('freerouter', { chat: async () => Promise.reject(Object.assign(new Error('400 bad'), { status: 400 })) }), mapModel: (m) => m },
      { provider: stub('nvidia', { chat: fallbackChat }), mapModel: (m) => m },
    );
    await expect(chain.chat({ model: 'fr-code', messages: [] })).rejects.toMatchObject({ status: 400 });
    expect(fallbackChat).not.toHaveBeenCalled();
  });

  it('never splices a fallback answer after the primary streamed output', async () => {
    const chain = new FallbackProvider(
      {
        provider: stub('freerouter', {
          async *chatWithToolsStream() {
            yield { type: 'text_delta', delta: 'partial' } as ChatWithToolsStreamEvent;
            throw Object.assign(new Error('502'), { status: 502 });
          },
        }),
        mapModel: (m) => m,
      },
      { provider: stub('nvidia', { async *chatWithToolsStream() { yield { type: 'final', turn: { text: 'nim', toolCalls: [], stopReason: 'end_turn' } } as ChatWithToolsStreamEvent; } }), mapModel: (m) => m },
    );
    await expect(collect(chain.chatWithToolsStream({ model: 'fr-code', messages: [], tools: [] }))).rejects.toMatchObject({ status: 502 });
  });

  it('maps FreeRouter ids to direct NIM ids', () => {
    expect(freeRouterToNimModel('nvidia/nvidia/nemotron-3-ultra-550b-a55b', {})).toBe('nvidia/nemotron-3-ultra-550b-a55b');
    expect(freeRouterToNimModel('fr-vision', {})).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
    expect(freeRouterToNimModel('fr-code', { NVIDIA_NIM_MODEL: 'moonshotai/kimi-k3.1-pro' })).toBe('moonshotai/kimi-k3.1-pro');
  });
});

describe('truncated streaming turns', () => {
  it('keeps max_tokens when the output limit cuts a tool call off', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'edit_file', arguments: '{"edits":[{"pa' } }] } }] }),
          frame({ choices: [{ delta: {}, finish_reason: 'length' }] }),
          'data: [DONE]\n\n',
        ]),
      ),
    );
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    const events = await collect(provider.chatWithToolsStream!({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }], tools: [] }));
    const final = events.find((event) => event.type === 'final');
    expect(final && final.type === 'final' && final.turn.stopReason).toBe('max_tokens');
  });
});

describe('streamed request header timeout', () => {
  it('gives up, as a rotatable timeout, when the gateway never sends response headers', async () => {
    const { OpenAICompatibleProvider } = await import('../openaiCompatibleProvider');
    class StallProvider extends OpenAICompatibleProvider {
      readonly id = 'stall' as never;
      readonly name = 'Stall';
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      ),
    );
    const provider = new StallProvider({ apiKey: 'sk-test' }, 'https://stall.invalid/v1', { streamIdleTimeoutMs: 30 });
    const started = Date.now();
    await expect(
      collect(provider.chatWithToolsStream({ model: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [] } as never)),
    ).rejects.toMatchObject({ timedOut: true, status: 504 });
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe('readSseData idle timeout', () => {
  it('times out when only keepalive comments arrive', async () => {
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(': connected\n\n'));
        timer = setInterval(() => controller.enqueue(encoder.encode(': keepalive\n\n')), 10);
      },
      cancel() {
        clearInterval(timer);
      },
    });
    const started = Date.now();
    const read = async () => {
      for await (const _ of readSseData(body, { idleTimeoutMs: 80 })) void _;
    };
    await expect(read()).rejects.toMatchObject({ status: 504, timedOut: true });
    expect(Date.now() - started).toBeLessThan(1_000);
    clearInterval(timer);
  });
});

describe('readSseData with a keepalive allowance (a gateway that buffers tool calls)', () => {
  function keepalivesThen(dataAfterMs: number | null, keepaliveEveryMs = 10): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    let late: ReturnType<typeof setTimeout> | undefined;
    return new ReadableStream<Uint8Array>({
      start(controller) {
        timer = setInterval(() => controller.enqueue(encoder.encode(': keepalive\n\n')), keepaliveEveryMs);
        if (dataAfterMs !== null) {
          late = setTimeout(() => {
            clearInterval(timer);
            controller.enqueue(encoder.encode('data: {"call":1}\n\ndata: [DONE]\n\n'));
            controller.close();
          }, dataAfterMs);
        }
      },
      cancel() {
        clearInterval(timer);
        clearTimeout(late);
      },
    });
  }
  const readAll = async (body: ReadableStream<Uint8Array>, opts: { idleTimeoutMs: number; keepaliveTimeoutMs?: number; keepalivesCountOnceStarted?: boolean }) => {
    const out: string[] = [];
    for await (const data of readSseData(body, opts)) out.push(data);
    return out;
  };

  it('waits past the idle limit for data while keepalives keep coming', async () => {
    await expect(readAll(keepalivesThen(200), { idleTimeoutMs: 60, keepaliveTimeoutMs: 1_000 })).resolves.toEqual(['{"call":1}']);
  });

  it('still gives up at the keepalive cap, and says it saw keepalives only', async () => {
    const started = Date.now();
    await expect(readAll(keepalivesThen(null), { idleTimeoutMs: 40, keepaliveTimeoutMs: 150 })).rejects.toMatchObject({
      timedOut: true,
      message: expect.stringMatching(/keepalives only/),
    });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('gives a started reply the longer wait, and one that never starts only the idle limit', async () => {
    const encoder = new TextEncoder();
    const first = (stream: ReadableStream<Uint8Array>) => new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode('data: {"role":1}\n\n'));
        for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) controller.enqueue(chunk);
        controller.close();
      },
    });
    const opts = { idleTimeoutMs: 60, keepaliveTimeoutMs: 1_000, keepalivesCountOnceStarted: true };
    await expect(readAll(first(keepalivesThen(250)), opts)).resolves.toEqual(['{"role":1}', '{"call":1}']);
    await expect(readAll(keepalivesThen(250), opts)).rejects.toMatchObject({ timedOut: true });
  });

  it('gives up at the idle limit once keepalives stop too', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(': keepalive\n\n'));
      },
    });
    const started = Date.now();
    await expect(readAll(body, { idleTimeoutMs: 60, keepaliveTimeoutMs: 5_000 })).rejects.toMatchObject({ timedOut: true });
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('stalled stream retry', () => {
  it('retries once, on a single key, when a stream sends only keepalives', async () => {
    const { OpenAICompatibleProvider } = await import('../openaiCompatibleProvider');
    class OneKeyProvider extends OpenAICompatibleProvider {
      readonly id = 'onekey' as never;
      readonly name = 'One key';
    }
    const encoder = new TextEncoder();
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          let timer: ReturnType<typeof setInterval> | undefined;
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              timer = setInterval(() => controller.enqueue(encoder.encode(': keepalive\n\n')), 5);
            },
            cancel() {
              clearInterval(timer);
            },
          });
          return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
        }
        return sseResponse([frame({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n']);
      }),
    );
    const provider = new OneKeyProvider({ apiKey: 'sk-test' }, 'https://onekey.invalid/v1', { streamIdleTimeoutMs: 40 });
    const events = await collect(provider.chatWithToolsStream({ model: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [] } as never));
    expect(calls).toBe(2);
    expect(events.some((e) => e.type === 'status' && /retrying once/.test(e.message))).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'final', turn: { text: 'ok' } });
  });
});

describe('stall handling with several keys', () => {
  it('retries a stall once, not once per key', async () => {
    process.env.FREE_ROUTER_API_KEY_1 = 'k1';
    process.env.FREE_ROUTER_API_KEY_2 = 'k2';
    const { OpenAICompatibleProvider } = await import('../openaiCompatibleProvider');
    class PoolProvider extends OpenAICompatibleProvider {
      readonly id = 'freerouter' as never;
      readonly name = 'Pool';
    }
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        calls += 1;
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      }),
    );
    const provider = new PoolProvider({ apiKey: '' }, 'https://pool.invalid/v1', { poolId: 'freerouter', streamIdleTimeoutMs: 20 });
    await expect(collect(provider.chatWithToolsStream({ model: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [] } as never))).rejects.toMatchObject({ timedOut: true });
    expect(calls).toBe(2);
  });
});

describe('FallbackProvider breaker scope', () => {
  const stub = (id: 'freerouter' | 'nvidia', impl: Partial<Provider>): Provider => ({ id, validate: async () => ({ ok: true }), chat: async () => 'unused', ...impl });

  it('trips per model: a stalled model does not send other models to the fallback', async () => {
    const primaryChat = vi.fn(async (p: { model: string }) => {
      if (p.model === 'stalls') throw Object.assign(new Error('stalled'), { status: 504, timedOut: true });
      return 'primary';
    });
    const chain = new FallbackProvider(
      { provider: stub('freerouter', { chat: primaryChat as never }), mapModel: (m) => m },
      { provider: stub('nvidia', { chat: async () => 'fallback' }), mapModel: (m) => m },
    );
    await expect(chain.chat({ model: 'stalls', messages: [] })).resolves.toBe('fallback');
    await expect(chain.chat({ model: 'healthy', messages: [] })).resolves.toBe('primary');
    await expect(chain.chat({ model: 'stalls', messages: [] })).resolves.toBe('fallback');
    expect(primaryChat).toHaveBeenCalledTimes(2);
  });

  it('degrades a stalled main model to the fast model on the primary, then keeps using it', async () => {
    const seen: string[] = [];
    const primaryChat = vi.fn(async (p: { model: string }) => {
      seen.push(`primary:${p.model}`);
      if (p.model === 'main') throw Object.assign(new Error('stalled'), { status: 504, timedOut: true });
      return `primary-${p.model}`;
    });
    const fallbackChat = vi.fn(async (p: { model: string }) => `fallback-${p.model}`);
    const chain = new FallbackProvider(
      { provider: stub('freerouter', { chat: primaryChat as never }), mapModel: (m) => m },
      { provider: stub('nvidia', { chat: fallbackChat as never }), mapModel: (m) => `nim-${m}` },
      undefined,
      'fast',
    );
    await expect(chain.chat({ model: 'main', messages: [] })).resolves.toBe('primary-fast');
    // The main model is benched: the next turn skips it and goes straight to the fast model.
    await expect(chain.chat({ model: 'main', messages: [] })).resolves.toBe('primary-fast');
    expect(seen).toEqual(['primary:main', 'primary:fast', 'primary:fast']);
    expect(fallbackChat).not.toHaveBeenCalled();
  });

  it('uses the fallback fast model when the primary fast model also fails', async () => {
    const primaryChat = vi.fn(async () => {
      throw Object.assign(new Error('stalled'), { status: 504, timedOut: true });
    });
    const fallbackChat = vi.fn(async (p: { model: string }) => `fallback-${p.model}`);
    const chain = new FallbackProvider(
      { provider: stub('freerouter', { chat: primaryChat as never }), mapModel: (m) => m },
      { provider: stub('nvidia', { chat: fallbackChat as never }), mapModel: (m) => `nim-${m}` },
      undefined,
      'fast',
    );
    await expect(chain.chat({ model: 'main', messages: [] })).resolves.toBe('fallback-nim-fast');
  });

  it('does not degrade on a non-stall failure: the fallback gets the same model', async () => {
    const chain = new FallbackProvider(
      { provider: stub('freerouter', { chat: (async () => { throw Object.assign(new Error('bad gateway'), { status: 502 }); }) as never }), mapModel: (m) => m },
      { provider: stub('nvidia', { chat: (async (p: { model: string }) => `fallback-${p.model}`) as never }), mapModel: (m) => `nim-${m}` },
      undefined,
      'fast',
    );
    await expect(chain.chat({ model: 'main', messages: [] })).resolves.toBe('fallback-nim-main');
  });

  it('streams the fast model after a stall before any output', async () => {
    const streamed: string[] = [];
    const primary = stub('freerouter', {
      chatWithToolsStream: async function* (p: { model: string }) {
        streamed.push(p.model);
        if (p.model === 'main') throw Object.assign(new Error('stalled'), { status: 504, timedOut: true });
        yield { type: 'text_delta', delta: 'ok' } as ChatWithToolsStreamEvent;
        yield { type: 'final', turn: { text: 'ok', toolCalls: [] } } as unknown as ChatWithToolsStreamEvent;
      } as never,
    });
    const chain = new FallbackProvider({ provider: primary, mapModel: (m) => m }, { provider: stub('nvidia', {}), mapModel: (m) => m }, undefined, 'fast');
    const events = await collect(chain.chatWithToolsStream!({ model: 'main', messages: [], tools: [] } as never));
    expect(streamed).toEqual(['main', 'fast']);
    expect(events.some((e) => e.type === 'status' && /fast model/.test((e as { message: string }).message))).toBe(true);
    expect(events.some((e) => e.type === 'text_delta')).toBe(true);
  });

  it("maps FreeRouter's fast default to NIM's fast model", () => {
    expect(freeRouterToNimModel('groq/openai/gpt-oss-120b', {})).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
    expect(freeRouterToNimModel('fr-code', {})).toBe('nvidia/nemotron-3-ultra-550b-a55b');
  });
});

describe('streamed tool calls cut off mid-arguments', () => {
  it('raises a connection dropped mid-arguments, so half-written arguments are never run', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'create_files', arguments: '{"files":[{"path":"a.ts","con' } }] } }] }),
          // connection drops here: no finish_reason, no [DONE]
        ]),
      ),
    );
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    await expect(collect(provider.chatWithToolsStream!({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }], tools: [] }))).rejects.toMatchObject({
      dropped: true,
      code: 'UND_ERR_SOCKET',
    });
  });

  it('calls a finished reply with badly written arguments invalid, not cut off', async () => {
    const args = '{"path":"a.ts","search":"say "hi"","replace":"x"}';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'edit_file', arguments: args } }] } }] }),
          frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
          'data: [DONE]\n\n',
        ]),
      ),
    );
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    const events = await collect(provider.chatWithToolsStream!({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }], tools: [] }));
    const final = events.find((event) => event.type === 'final');
    const turn = final && final.type === 'final' ? final.turn : null;
    expect(turn?.stopReason).toBe('tool_use');
    expect(turn?.toolCalls[0]?.invalidArguments).toContain('JSON');
  });

  it('still reports tool_use when the arguments are complete JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'git_status', arguments: '{}' } }] } }] }),
          'data: [DONE]\n\n',
        ]),
      ),
    );
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    const events = await collect(provider.chatWithToolsStream!({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }], tools: [] }));
    const final = events.find((event) => event.type === 'final');
    expect(final && final.type === 'final' ? final.turn.stopReason : null).toBe('tool_use');
  });
});

describe('a key rejected as invalid while streaming', () => {
  it('names the variable to fix and goes on with the next key', async () => {
    process.env.FREE_ROUTER_API_KEY_1 = 'sk-fr-dead';
    process.env.FREE_ROUTER_API_KEY_2 = 'sk-fr-live';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const auth = (init.headers as Record<string, string>).Authorization;
        if (auth === 'Bearer sk-fr-dead') return new Response('{"error":{"message":"invalid api key"}}', { status: 401 });
        return sseResponse([frame({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n']);
      }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const provider = new FreeRouterProvider({ apiKey: '' });
    const events = await collect(provider.chatWithToolsStream({ model: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [] } as never));
    const status = events.find((e) => e.type === 'status') as { message: string } | undefined;
    expect(status?.message).toMatch(/^FREE_ROUTER_API_KEY_1 was rejected as invalid .*replace or remove it/);
    expect(status?.message).not.toContain('sk-fr-dead');
    expect(events.at(-1)).toMatchObject({ type: 'final', turn: { text: 'ok' } });
    expect(warn.mock.calls.some(([line]) => /FREE_ROUTER_API_KEY_1 \(freerouter\) was rejected as invalid/.test(String(line)))).toBe(true);
    warn.mockRestore();
  });
});

describe('stream end without a finish_reason or [DONE]', () => {
  const run = async (frames: string[]) => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(frames)));
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    const events = await collect(provider.chatWithToolsStream!({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }], tools: [] }));
    const final = events.find((event) => event.type === 'final');
    return final && final.type === 'final' ? final.turn.stopReason : null;
  };

  it('raises a text reply cut off before any finish as a dropped connection, not as an output limit', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([frame({ choices: [{ delta: { content: 'The answer is in the midd' } }] })])));
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    await expect(collect(provider.chatWithToolsStream!({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }], tools: [] }))).rejects.toMatchObject({
      dropped: true,
    });
  });

  it('keeps a reply that sends finish_reason but no [DONE] as finished', async () => {
    expect(await run([frame({ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] })])).toBe('end_turn');
  });

  it('keeps a reply that sends [DONE] but no finish_reason as finished', async () => {
    expect(await run([frame({ choices: [{ delta: { content: 'Done.' } }] }), 'data: [DONE]\n\n'])).toBe('end_turn');
  });
});

describe('readSseData done marker', () => {
  it('reports [DONE] only when the stream sent it', async () => {
    const { readSseData: read } = await import('../sse');
    const seen: string[] = [];
    for await (const _ of read(sseResponse(['data: {"a":1}\n\n', 'data: [DONE]\n\n']).body!, { onDone: () => seen.push('done') })) void _;
    for await (const _ of read(sseResponse(['data: {"a":1}\n\n']).body!, { onDone: () => seen.push('done') })) void _;
    expect(seen).toEqual(['done']);
  });
});
