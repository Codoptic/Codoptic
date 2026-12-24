import { afterEach, describe, expect, it, vi } from 'vitest';
import { FreeRouterProvider, FREE_ROUTER_PREFERRED_MODEL } from '../freerouter';
import { FallbackProvider, freeRouterToNimModel, isFallbackWorthy, isModelUnavailable, resetFallbackBreakers } from '../fallback';
import { resetKeyPools } from '../keyPool';
import { getProviderDefaultModel, getProviderRescueModel, FREE_ROUTER_MODELS, PROVIDER_DEFAULTS } from '../../utils/provider-models';
import { modelAcceptsImages } from '../vision';
import type { ChatWithToolsStreamEvent, Provider } from '../types';

// 20 Dec 2026: the pinned default nemotron-3-ultra started answering 400 upstream_request_rejected on FreeRouter
// and DEGRADED on direct NIM, so every browser run on the default model failed (QA pass 3, live re-check).

const PINNED = 'nvidia/nvidia/nemotron-3-ultra-550b-a55b';
const refused = () => Object.assign(new Error('400 The upstream rejected this request (upstream_request_rejected)'), { status: 400 });
const degraded = () => Object.assign(new Error("400 Function id '948f': DEGRADED function cannot be invoked"), { status: 400 });

const stub = (id: 'freerouter' | 'nvidia', impl: Partial<Provider>): Provider => ({ id, validate: async () => ({ ok: true }), chat: async () => 'unused', ...impl });

async function collect(stream: AsyncIterable<ChatWithToolsStreamEvent>): Promise<ChatWithToolsStreamEvent[]> {
  const out: ChatWithToolsStreamEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

function chain(primaryChat: (p: { model: string }) => Promise<string>, fallbackChat: (p: { model: string }) => Promise<string>) {
  return new FallbackProvider(
    { provider: stub('freerouter', { chat: primaryChat as never }), mapModel: (m) => m },
    { provider: stub('nvidia', { chat: fallbackChat as never }), mapModel: (m) => freeRouterToNimModel(m, {}) },
    undefined,
    'groq/openai/gpt-oss-120b',
    (m) => getProviderRescueModel('freerouter', m, {}),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetKeyPools();
  resetFallbackBreakers();
});

describe('isModelUnavailable', () => {
  it('recognises a refused or degraded model, and not a bad request or an outage', () => {
    expect(isModelUnavailable(refused())).toBe(true);
    expect(isModelUnavailable(degraded())).toBe(true);
    expect(isModelUnavailable(Object.assign(new Error('404 model not found'), { status: 404 }))).toBe(true);
    expect(isModelUnavailable(Object.assign(new Error('400 messages: field required'), { status: 400 }))).toBe(false);
    expect(isModelUnavailable(Object.assign(new Error('502 bad gateway'), { status: 502 }))).toBe(false);
    expect(isModelUnavailable(Object.assign(new Error('aborted'), { name: 'AbortError', status: 404 }))).toBe(false);
    // A refused model alone does not justify the other provider: that provider would get the same refused model.
    expect(isFallbackWorthy(refused())).toBe(false);
  });

  it("reads the gateway's real 400 upstream_request_rejected body as a refused model", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { message: 'The upstream rejected this request', type: 'invalid_request_error', code: 'upstream_request_rejected' } }), { status: 400 }),
      ),
    );
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    const err = await provider.chat({ model: PINNED, messages: [{ role: 'user', content: 'hi' }] }).catch((e: unknown) => e);
    expect(isModelUnavailable(err)).toBe(true);
  });
});

describe('FallbackProvider rescue model', () => {
  it('moves a refused pinned model to fr-code on the same gateway, and keeps using it while benched', async () => {
    const seen: string[] = [];
    const fallbackChat = vi.fn(async (p: { model: string }) => `nim-${p.model}`);
    const c = chain(async (p) => {
      seen.push(p.model);
      if (p.model === PINNED) throw refused();
      return `fr-${p.model}`;
    }, fallbackChat);
    await expect(c.chat({ model: PINNED, messages: [] })).resolves.toBe('fr-fr-code');
    await expect(c.chat({ model: PINNED, messages: [] })).resolves.toBe('fr-fr-code');
    expect(seen).toEqual([PINNED, 'fr-code', 'fr-code']);
    expect(fallbackChat).not.toHaveBeenCalled();
  });

  it('goes to the fallback with the rescue mapping (not the refused model) when the rescue also fails', async () => {
    const fallbackChat = vi.fn(async (p: { model: string }) => `nim-${p.model}`);
    const c = chain(async (p) => {
      if (p.model === PINNED) throw refused();
      throw Object.assign(new Error('503 busy'), { status: 503 });
    }, fallbackChat);
    await expect(c.chat({ model: PINNED, messages: [] })).resolves.toBe('nim-nvidia/nemotron-3-ultra-550b-a55b');
    expect(fallbackChat).toHaveBeenCalledTimes(1);
  });

  it('does not rescue an alias: a refused fr-code request is returned as the caller error it is', async () => {
    const primaryChat = vi.fn(async () => Promise.reject(refused()));
    const fallbackChat = vi.fn(async () => 'nim');
    const c = chain(primaryChat as never, fallbackChat as never);
    await expect(c.chat({ model: 'fr-code', messages: [] })).rejects.toMatchObject({ status: 400 });
    expect(primaryChat).toHaveBeenCalledTimes(1);
    expect(fallbackChat).not.toHaveBeenCalled();
  });

  it('streams on the rescue model and says why, before any output', async () => {
    const streamed: string[] = [];
    const primary = stub('freerouter', {
      chatWithToolsStream: async function* (p: { model: string }) {
        streamed.push(p.model);
        if (p.model === PINNED) throw degraded();
        yield { type: 'text_delta', delta: 'ok' } as ChatWithToolsStreamEvent;
        yield { type: 'final', turn: { text: 'ok', toolCalls: [] } } as unknown as ChatWithToolsStreamEvent;
      } as never,
    });
    const c = new FallbackProvider(
      { provider: primary, mapModel: (m) => m },
      { provider: stub('nvidia', {}), mapModel: (m) => m },
      undefined,
      'groq/openai/gpt-oss-120b',
      (m) => getProviderRescueModel('freerouter', m, {}),
    );
    const events = await collect(c.chatWithToolsStream!({ model: PINNED, messages: [], tools: [] } as never));
    expect(streamed).toEqual([PINNED, 'fr-code']);
    const status = events.find((e) => e.type === 'status') as { message: string } | undefined;
    expect(status?.message).toMatch(/unavailable upstream.*continuing on fr-code/);
    expect(events.some((e) => e.type === 'text_delta')).toBe(true);
  });

  it('stays without a rescue when none is configured: a refused model is a caller error, as before', async () => {
    const fallbackChat = vi.fn(async () => 'nim');
    const c = new FallbackProvider(
      { provider: stub('freerouter', { chat: async () => Promise.reject(refused()) }), mapModel: (m) => m },
      { provider: stub('nvidia', { chat: fallbackChat }), mapModel: (m) => m },
    );
    await expect(c.chat({ model: PINNED, messages: [] })).rejects.toMatchObject({ status: 400 });
    expect(fallbackChat).not.toHaveBeenCalled();
  });
});

describe('default and rescue models', () => {
  it('defaults FreeRouter to a model that takes tools and images, listed first', () => {
    expect(PROVIDER_DEFAULTS.freerouter).toBe('fr-code');
    expect(FREE_ROUTER_MODELS[0]).toBe(PROVIDER_DEFAULTS.freerouter);
    expect(new Set(FREE_ROUTER_MODELS).size).toBe(FREE_ROUTER_MODELS.length);
    expect(modelAcceptsImages('freerouter', PROVIDER_DEFAULTS.freerouter, {})).toBe(true);
    expect(modelAcceptsImages('nvidia', PROVIDER_DEFAULTS.nvidia, {})).toBe(true);
    // The alias falls back to NIM's own ladder, which starts at Ultra and moves on when an account cannot call it. expect(freeRouterToNimModel(PROVIDER_DEFAULTS.freerouter, {})).toBe('nvidia/nemotron-3-ultra-550b-a55b');
  });

  it('still lets FREE_ROUTER_MODEL choose the default on the server', () => {
    const before = process.env.FREE_ROUTER_MODEL;
    process.env.FREE_ROUTER_MODEL = 'groq/openai/gpt-oss-120b';
    try {
      expect(getProviderDefaultModel('freerouter')).toBe('groq/openai/gpt-oss-120b');
    } finally {
      if (before === undefined) delete process.env.FREE_ROUTER_MODEL;
      else process.env.FREE_ROUTER_MODEL = before;
    }
  });

  it('rescues pinned FreeRouter models to fr-code, not aliases or other providers, and can be turned off', () => {
    expect(getProviderRescueModel('freerouter', PINNED, {})).toBe('fr-code');
    expect(getProviderRescueModel('freerouter', 'fr-quality', {})).toBeNull();
    expect(getProviderRescueModel('nvidia', 'nvidia/nemotron-3-ultra-550b-a55b', {})).toBeNull();
    expect(getProviderRescueModel('freerouter', PINNED, { FREE_ROUTER_RESCUE_MODEL: 'fr-quality' })).toBe('fr-quality');
    expect(getProviderRescueModel('freerouter', PINNED, { FREE_ROUTER_RESCUE_MODEL: 'off' })).toBeNull();
  });
});

describe('a refusal inside a stream', () => {
  // The gateway answers a streamed call with 200 and an error frame, not a 400 (probed 20 Dec 2026).
  const refusalStream = () =>
    new Response(
      ': freerouter connected\n\ndata: {"error":{"message":"No eligible upstream produced a complete response","type":"server_error","code":"upstream_request_rejected"}}\n\n',
      { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
    );

  it('is read as a refused model, keeping the gateway code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => refusalStream()));
    const provider = new FreeRouterProvider({ apiKey: 'sk-fr-test' });
    const err = await collect(provider.chatWithToolsStream!({ model: PINNED, messages: [{ role: 'user', content: 'hi' }], tools: [] })).catch((e: unknown) => e);
    expect((err as Error).message).toContain('upstream_request_rejected');
    expect(isModelUnavailable(err)).toBe(true);
  });

  it('sends the real FreeRouter stream for a refused model on to fr-code, not to the same model on NIM', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const model = JSON.parse(String(init.body)).model as string;
        asked.push(model);
        if (model === PINNED) return refusalStream();
        return new Response(
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }),
    );
    const nim = vi.fn();
    const c = new FallbackProvider(
      { provider: new FreeRouterProvider({ apiKey: 'sk-fr-test' }), mapModel: (m) => m },
      { provider: stub('nvidia', { chatWithToolsStream: nim as never }), mapModel: (m) => freeRouterToNimModel(m, {}) },
      undefined,
      'groq/openai/gpt-oss-120b',
      (m) => getProviderRescueModel('freerouter', m, {}),
    );
    const events = await collect(c.chatWithToolsStream!({ model: PINNED, messages: [{ role: 'user', content: 'hi' }], tools: [] }));
    expect(asked[0]).toBe(PINNED);
    // fr-code's ladder tries Ultra through OpenRouter first, which answers here.
    expect(asked.at(-1)).toBe(FREE_ROUTER_PREFERRED_MODEL);
    expect(asked).not.toContain('nvidia/nemotron-3-ultra-550b-a55b');
    expect(nim).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ type: 'final', turn: { text: 'ok' } });
  });
});

describe('the breaker backs off a model that keeps failing (re-bench sys8: a 502-ing helper retried every 45 s)', () => {
  it('doubles the time out after each failure in a row, and a success clears it', async () => {
    vi.useFakeTimers();
    try {
      const outage = () => Object.assign(new Error('502 bad gateway'), { status: 502 });
      let primaryUp = false;
      const primaryCalls: number[] = [];
      const provider = new FallbackProvider(
        { provider: stub('freerouter', { chat: async () => { primaryCalls.push(Date.now()); if (!primaryUp) throw outage(); return 'primary'; } }), mapModel: (m) => m },
        { provider: stub('nvidia', { chat: async () => 'fallback' }), mapModel: (m) => m },
      );
      const ask = () => provider.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
      const start = Date.now();
      expect(await ask()).toBe('fallback'); // strike 1: benched 45 s
      vi.setSystemTime(start + 44_000);
      await ask();
      expect(primaryCalls).toHaveLength(1);
      vi.setSystemTime(start + 46_000);
      await ask(); // strike 2: benched 90 s
      expect(primaryCalls).toHaveLength(2);
      vi.setSystemTime(start + 46_000 + 89_000);
      await ask();
      expect(primaryCalls).toHaveLength(2);
      vi.setSystemTime(start + 46_000 + 91_000);
      primaryUp = true;
      expect(await ask()).toBe('primary');
      // Cleared: the next failure benches it for 45 s again, not 180 s.
      primaryUp = false;
      const again = Date.now();
      await ask();
      vi.setSystemTime(again + 46_000);
      await ask();
      expect(primaryCalls).toHaveLength(5);
    } finally {
      vi.useRealTimers();
    }
  });
});
