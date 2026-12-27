import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FreeRouterProvider, FREE_ROUTER_STEADY_MODEL, resetDirectRoute } from '../freerouter';
import { getKeyPool, resetKeyPools } from '../keyPool';
import type { ChatWithToolsStreamEvent } from '../types';

// Measured 26 Dec 2026: Nemotron began its reply in about 1 s at NVIDIA and in 4 to 7 s through the gateway.

const calls: Array<{ host: string; body: Record<string, unknown> }> = [];
let nvidia: () => Response;

const sse = (...frames: unknown[]) => new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
const says = (text: string) => sse({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
const fails = (status: number) => new Response(JSON.stringify({ error: { message: 'no' } }), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv('FREE_ROUTER_API_KEY', 'sk-fr-test');
  vi.stubEnv('NVIDIA_NIM_API_KEY_1', 'nvapi-a');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const host = new URL(url).host;
    calls.push({ host, body: JSON.parse(String(init.body)) });
    return host.includes('nvidia') ? nvidia() : says('from the gateway');
  }));
});
afterEach(() => {
  resetKeyPools();
  resetDirectRoute();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function ask(model: string, provider = new FreeRouterProvider({ apiKey: '' })) {
  const events: ChatWithToolsStreamEvent[] = [];
  for await (const event of provider.chatWithToolsStream({ model, messages: [{ role: 'user', content: 'hi' }], tools: [] })) events.push(event);
  const final = events.find((event) => event.type === 'final');
  return { text: final?.type === 'final' ? final.turn.text : '', hosts: calls.map((call) => (call.host.includes('nvidia') ? 'nvidia' : 'gateway')) };
}

describe('NVIDIA models are asked at NVIDIA first', () => {
  it('sends the model under NVIDIA\'s own name with thinking off its way', async () => {
    nvidia = () => says('from nvidia');
    expect(await ask(FREE_ROUTER_STEADY_MODEL)).toEqual({ text: 'from nvidia', hosts: ['nvidia'] });
    expect(calls[0]!.body).toMatchObject({ model: 'nvidia/nemotron-3.5-super-vl-120b-a12b', chat_template_kwargs: { enable_thinking: false } });
    expect(calls[0]!.body.reasoning_effort).toBeUndefined();
  });

  it('begins the reply for the model, and hands the text back with its beginning', async () => {
    nvidia = () => says('const a = 1;');
    const turnFor = async (tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>) => {
      const events: ChatWithToolsStreamEvent[] = [];
      for await (const event of new FreeRouterProvider({ apiKey: '' }).chatWithToolsStream({ model: FREE_ROUTER_STEADY_MODEL, messages: [{ role: 'user', content: 'hi' }], tools, begin: '@@FILE_TEXT@@\n' })) events.push(event);
      return { shown: events.flatMap((event) => (event.type === 'text_delta' ? [event.delta] : [])).join(''), final: events.flatMap((event) => (event.type === 'final' ? [event.turn.text] : []))[0] };
    };
    expect(await turnFor([])).toEqual({ shown: '@@FILE_TEXT@@\nconst a = 1;', final: '@@FILE_TEXT@@\nconst a = 1;' });
    expect(calls[0]!.body).toMatchObject({ continue_final_message: true, add_generation_prompt: false });
    expect((calls[0]!.body.messages as unknown[]).at(-1)).toEqual({ role: 'assistant', content: '@@FILE_TEXT@@\n' });
    // With tools on offer the model must be free to call one.
    expect((await turnFor([{ name: 'read_file', description: 'x', inputSchema: { type: 'object', properties: {} } }])).final).toBe('const a = 1;');
    expect(calls[1]!.body.continue_final_message).toBeUndefined();
  });

  it('does not send the beginning to the gateway, which is not known to go on from it', async () => {
    nvidia = () => fails(503);
    for await (const _ of new FreeRouterProvider({ apiKey: '' }).chatWithToolsStream({ model: FREE_ROUTER_STEADY_MODEL, messages: [{ role: 'user', content: 'hi' }], tools: [], begin: 'x' })) void _;
    expect((calls.at(-1)!.body.messages as unknown[])).toHaveLength(1);
  });

  it('asks the gateway when NVIDIA fails, and goes straight there for the next minute', async () => {
    nvidia = () => fails(503);
    const provider = new FreeRouterProvider({ apiKey: '' });
    expect((await ask(FREE_ROUTER_STEADY_MODEL, provider)).text).toBe('from the gateway');
    calls.length = 0;
    expect(await ask(FREE_ROUTER_STEADY_MODEL, provider)).toEqual({ text: 'from the gateway', hosts: ['gateway'] });
  });

  it('does not take busy keys for an outage: the next request goes to NVIDIA again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      nvidia = () => says('from nvidia');
      const pool = getKeyPool('nvidia');
      const held = await Promise.all(Array.from({ length: pool.maxConcurrencyPerKey }, () => pool.acquire()));
      const provider = new FreeRouterProvider({ apiKey: '' });
      const busy = ask(FREE_ROUTER_STEADY_MODEL, provider);
      await vi.advanceTimersByTimeAsync(6_000);
      expect((await busy).text).toBe('from the gateway');
      held.forEach((lease) => lease.release());
      expect((await ask(FREE_ROUTER_STEADY_MODEL, provider)).text).toBe('from nvidia');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays with the model while NVIDIA answers, though the gateway set it aside, and waits when it is full for a moment', async () => {
    const provider = new FreeRouterProvider({ apiKey: '' });
    getKeyPool('freerouter').blockModel('tokenharbor/deepseek-v4.1-flash:free');
    getKeyPool('freerouter').blockModel(FREE_ROUTER_STEADY_MODEL);
    nvidia = () => says('from nvidia');
    // Through the alias, whose ladder had gone on to the small models behind it.
    expect((await ask('fr-code', provider)).text).toBe('from nvidia');
    calls.length = 0;
    let refused = 1;
    nvidia = () => (refused-- > 0 ? fails(429) : says('from nvidia, a moment later'));
    const later = await ask('fr-code', provider);
    expect(later.text).toBe('from nvidia, a moment later');
    expect(later.hosts).not.toContain('gateway');
  }, 30_000);

  it('goes on to the next model when neither route has this one', async () => {
    const provider = new FreeRouterProvider({ apiKey: '' });
    getKeyPool('freerouter').blockModel(FREE_ROUTER_STEADY_MODEL);
    getKeyPool('freerouter').blockModel('tokenharbor/deepseek-v4.1-flash:free');
    nvidia = () => fails(503);
    expect((await ask('fr-code', provider)).text).toBe('from the gateway');
    expect(calls.at(-1)!.body.model).toBe('fr-code');
  });

  it('sends every other model to the gateway, and all of them when turned off', async () => {
    nvidia = () => says('from nvidia');
    expect((await ask('tokenharbor/deepseek-v4.1-flash:free')).hosts).toEqual(['gateway']);
    calls.length = 0;
    vi.stubEnv('FREE_ROUTER_NVIDIA_DIRECT', 'off');
    expect((await ask(FREE_ROUTER_STEADY_MODEL)).hosts).toEqual(['gateway']);
  });

  it('answers a plain request the same way', async () => {
    nvidia = () => new Response(JSON.stringify({ choices: [{ message: { content: 'from nvidia' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    await expect(new FreeRouterProvider({ apiKey: '' }).chat({ model: FREE_ROUTER_STEADY_MODEL, messages: [{ role: 'user', content: 'hi' }] })).resolves.toBe('from nvidia');
    expect(calls).toHaveLength(1);
  });
});
