import { afterEach, describe, expect, it, vi } from 'vitest';
import { FreeRouterProvider, freeRouterModelLadder, FREE_ROUTER_PREFERRED_MODEL, FREE_ROUTER_STEADY_MODEL } from '../freerouter';
import { resetKeyPools } from '../keyPool';
import type { ChatWithToolsStreamEvent } from '../types';

// Measured 2026-12-22: fr-code spent 7-12 s per request on two quota-exhausted Gemini hops before reaching Nemotron
// Ultra, every turn. Codoptic now asks for Ultra by name first and keeps the alias (with its own chain) as the last
// rung; a rung that is rate limited or failing is left at once and skipped for a few minutes.

afterEach(() => {
  resetKeyPools();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function sse(frames: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(`data: ${JSON.stringify(f)}\n\n`));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const ok = (model: string) => json(200, { model, choices: [{ message: { content: `from ${model}` }, finish_reason: 'stop' }] });
const quota = () => json(429, { error: { message: 'Upstream quota is temporarily exhausted', code: 'rate_limit_exceeded' } });

function provider(fetcher: (model: string) => Response): { p: FreeRouterProvider; seen: string[] } {
  vi.stubEnv('FREE_ROUTER_API_KEY', 'sk-fr-test');
  const seen: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const model = (JSON.parse(String(init.body)) as { model: string }).model;
      seen.push(model);
      return fetcher(model);
    }),
  );
  return { p: new FreeRouterProvider({ apiKey: '' }), seen };
}

describe('FreeRouter model ladder', () => {
  it('puts the preferred model before a text alias, and leaves other models alone', () => {
    expect(freeRouterModelLadder('fr-code', {})).toEqual([FREE_ROUTER_PREFERRED_MODEL, FREE_ROUTER_STEADY_MODEL, 'fr-code']);
    expect(freeRouterModelLadder('fr-quality', {})).toEqual([FREE_ROUTER_PREFERRED_MODEL, FREE_ROUTER_STEADY_MODEL, 'fr-quality']);
    expect(freeRouterModelLadder('fr-fast', {})).toEqual(['fr-fast']);
    expect(freeRouterModelLadder('fr-vision', {})).toEqual(['fr-vision']);
    expect(freeRouterModelLadder('google/gemini-3.6-flash', {})).toEqual(['google/gemini-3.6-flash']);
    expect(freeRouterModelLadder('fr-code', { FREE_ROUTER_MODEL_LADDER: 'a, b' })).toEqual(['a', 'b', 'fr-code']);
  });

  it('asks for the preferred model first and uses its answer', async () => {
    const { p, seen } = provider((model) => ok(model));
    await expect(p.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }] })).resolves.toBe(`from ${FREE_ROUTER_PREFERRED_MODEL}`);
    expect(seen).toEqual([FREE_ROUTER_PREFERRED_MODEL]);
  });

  it('steps down at once on a rate limit, keeps the key usable, and skips the rung on later calls', async () => {
    const { p, seen } = provider((model) => (model === FREE_ROUTER_PREFERRED_MODEL ? quota() : ok(model)));
    const started = Date.now();
    await expect(p.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }] })).resolves.toBe(`from ${FREE_ROUTER_STEADY_MODEL}`);
    await expect(p.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'again' }] })).resolves.toBe(`from ${FREE_ROUTER_STEADY_MODEL}`);
    // One failed hop in all: the second call went straight to the next rung, and nothing waited out a key bench.
    expect(seen).toEqual([FREE_ROUTER_PREFERRED_MODEL, FREE_ROUTER_STEADY_MODEL, FREE_ROUTER_STEADY_MODEL]);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('passes a rate-limited rung over for a minute, not five (OpenRouter free limits are per minute)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { p, seen } = provider((model) => (model === FREE_ROUTER_PREFERRED_MODEL && seen.length < 2 ? quota() : ok(model)));
      await expect(p.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }] })).resolves.toBe(`from ${FREE_ROUTER_STEADY_MODEL}`);
      vi.setSystemTime(Date.now() + 30_000);
      await expect(p.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }] })).resolves.toBe(`from ${FREE_ROUTER_STEADY_MODEL}`);
      vi.setSystemTime(Date.now() + 40_000);
      await expect(p.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }] })).resolves.toBe(`from ${FREE_ROUTER_PREFERRED_MODEL}`);
      expect(seen).toEqual([FREE_ROUTER_PREFERRED_MODEL, FREE_ROUTER_STEADY_MODEL, FREE_ROUTER_STEADY_MODEL, FREE_ROUTER_PREFERRED_MODEL]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes a rung refused again and again over for longer each time, and forgets the streak once it answers (sys16: daily quota)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let limited = true;
      const { p, seen } = provider((model) => (model === FREE_ROUTER_PREFERRED_MODEL && limited ? quota() : ok(model)));
      const ask = () => p.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }] });
      const asked = () => seen.filter((model) => model === FREE_ROUTER_PREFERRED_MODEL).length;
      await ask(); // refused: passed over for 1 minute
      vi.setSystemTime(Date.now() + 61_000);
      await ask(); // refused again: 2 minutes
      expect(asked()).toBe(2);
      vi.setSystemTime(Date.now() + 61_000);
      await ask();
      expect(asked()).toBe(2);
      vi.setSystemTime(Date.now() + 61_000);
      limited = false;
      await expect(ask()).resolves.toBe(`from ${FREE_ROUTER_PREFERRED_MODEL}`);
      expect(asked()).toBe(3);
      limited = true;
      await ask(); // a new streak starts at 1 minute
      vi.setSystemTime(Date.now() + 61_000);
      await ask();
      expect(asked()).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not step down on a bad request: the request is wrong, not the model', async () => {
    const { p, seen } = provider((model) => (model === FREE_ROUTER_PREFERRED_MODEL ? json(400, { error: { message: 'bad tools' } }) : ok(model)));
    await expect(p.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(/bad tools|400/);
    expect(seen).toEqual([FREE_ROUTER_PREFERRED_MODEL]);
  });

  it('steps down on the streamed tool path too', async () => {
    const { p, seen } = provider((model) =>
      model === FREE_ROUTER_PREFERRED_MODEL ? json(503, { error: { message: 'overloaded' } }) : sse([{ model, choices: [{ delta: { content: 'hello' }, finish_reason: 'stop' }] }]),
    );
    const events: ChatWithToolsStreamEvent[] = [];
    for await (const event of p.chatWithToolsStream({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }], tools: [] })) events.push(event);
    const final = events.find((event) => event.type === 'final');
    expect(final && final.type === 'final' ? final.turn.text : '').toBe('hello');
    expect(seen).toEqual([FREE_ROUTER_PREFERRED_MODEL, FREE_ROUTER_STEADY_MODEL]);
  });
});

describe('thinking off for a reply that only carries content', () => {
  it('asks a Nemotron rung for minimal effort, and asks again without it when the gateway refuses it', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubEnv('FREE_ROUTER_API_KEY', 'sk-fr-test');
    vi.stubEnv('FREE_ROUTER_MODEL_LADDER', FREE_ROUTER_STEADY_MODEL);
    let refuse = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        bodies.push(body);
        if (refuse && body.reasoning_effort === 'minimal') return json(400, { error: { message: 'The selected model does not support one or more requested capabilities', code: 'unsupported_capability' } });
        return sse([{ model: body.model, choices: [{ delta: { content: 'part' }, finish_reason: 'stop' }] }]);
      }),
    );
    const p = new FreeRouterProvider({ apiKey: '' });
    const run = async (thinking?: 'off') => {
      const events: ChatWithToolsStreamEvent[] = [];
      for await (const event of p.chatWithToolsStream({ model: 'fr-code', messages: [{ role: 'user', content: 'go on' }], tools: [], ...(thinking ? { thinking } : {}) })) events.push(event);
      const final = events.find((event) => event.type === 'final');
      return final && final.type === 'final' ? final.turn.text : '';
    };
    await expect(run('off')).resolves.toBe('part');
    expect(bodies.map((body) => [body.model, body.reasoning_effort])).toEqual([[FREE_ROUTER_STEADY_MODEL, 'minimal'], [FREE_ROUTER_STEADY_MODEL, undefined]]);
    // Not sent again to a model that refused it; nor to any later turn.
    refuse = false;
    await run('off');
    await run();
    expect(bodies.slice(2).map((body) => body.reasoning_effort)).toEqual([undefined, undefined]);
  });

  it('sends the switch only for Nemotron models on NVIDIA, never for the OpenRouter rung or an alias', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubEnv('FREE_ROUTER_API_KEY', 'sk-fr-test');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        bodies.push(body);
        return body.model === FREE_ROUTER_STEADY_MODEL ? sse([{ model: body.model, choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]) : quota();
      }),
    );
    const p = new FreeRouterProvider({ apiKey: '' });
    for await (const _event of p.chatWithToolsStream({ model: 'fr-code', messages: [{ role: 'user', content: 'x' }], tools: [], thinking: 'off' })) void _event;
    expect(bodies.map((body) => [body.model, body.reasoning_effort])).toEqual([[FREE_ROUTER_PREFERRED_MODEL, undefined], [FREE_ROUTER_STEADY_MODEL, 'minimal']]);
  });
});

describe('pictures go to a model that reads them', () => {
  it('skips the preferred text model when a request carries a screenshot', () => {
    expect(freeRouterModelLadder('fr-code', {}, true)).toEqual(['fr-vision', 'fr-code']);
    // Chosen by name, the steady model still cannot be sent pictures: the gateway answers 400 (QA C, F2).
    expect(freeRouterModelLadder(FREE_ROUTER_STEADY_MODEL, {}, true)).toEqual(['fr-vision', FREE_ROUTER_STEADY_MODEL]);
    expect(freeRouterModelLadder(FREE_ROUTER_STEADY_MODEL, {})).toEqual([FREE_ROUTER_STEADY_MODEL]);
    expect(freeRouterModelLadder('fr-code', { FREE_ROUTER_MODEL_LADDER: 'a' }, true)).toEqual(['fr-vision', 'fr-code']);
  });
});

describe('pictures are read once and the run stays on the strong model', () => {
  const picture = (data: string) => ({ mediaType: 'image/png', data });
  const requests: Array<{ model: string; text: string }> = [];
  const answer = (failVision = false) => vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { model: string; stream?: boolean };
    requests.push({ model: body.model, text: String(init.body) });
    if (body.model === 'fr-vision' && !body.stream) {
      if (failVision) return new Response('{"error":{"message":"bad picture"}}', { status: 400 });
      return Response.json({ choices: [{ message: { content: 'A red square on the left.' }, finish_reason: 'stop' }] });
    }
    return sse([{ model: body.model, choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]);
  });
  const send = async (data: string) => {
    const provider = new FreeRouterProvider({ apiKey: 'k' });
    for await (const _event of provider.chatWithToolsStream({ model: 'fr-code', messages: [{ role: 'user', content: 'What is this?', images: [picture(data)] }], tools: [] })) void _event;
  };

  it('asks the picture alias once, then sends its words to the coding model on every turn', async () => {
    requests.length = 0;
    vi.stubGlobal('fetch', answer());
    await send('AAAA');
    await send('AAAA');
    expect(requests.map((request) => request.model)).toEqual(['fr-vision', FREE_ROUTER_PREFERRED_MODEL, FREE_ROUTER_PREFERRED_MODEL]);
    expect(requests[0]!.text).toContain('image_url');
    expect(requests[1]!.text).toContain('A red square on the left.');
    expect(requests[1]!.text).not.toContain('image_url');
  });

  it('sends the picture itself to the picture alias when it could not be described', async () => {
    requests.length = 0;
    vi.stubGlobal('fetch', answer(true));
    await send('BBBB');
    expect(requests.at(-1)!.model).toBe('fr-vision');
    expect(requests.at(-1)!.text).toContain('image_url');
  });
});

describe('a rung the gateway does not have is not asked again on every turn', () => {
  it('skips the 404 rung for the next hour, then asks it once more', async () => {
    vi.useFakeTimers();
    try {
      const { p, seen } = provider((model) =>
        model === FREE_ROUTER_PREFERRED_MODEL ? json(404, { error: { message: 'model not found' } }) : ok(model),
      );
      const turn = () => p.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }] });
      await turn();
      expect(seen.filter((m) => m === FREE_ROUTER_PREFERRED_MODEL)).toHaveLength(1);
      seen.length = 0;
      await turn();
      expect(seen).not.toContain(FREE_ROUTER_PREFERRED_MODEL);
      seen.length = 0;
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await turn();
      expect(seen).not.toContain(FREE_ROUTER_PREFERRED_MODEL);
      seen.length = 0;
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      await turn();
      expect(seen).toContain(FREE_ROUTER_PREFERRED_MODEL);
    } finally {
      vi.useRealTimers();
    }
  });
});
