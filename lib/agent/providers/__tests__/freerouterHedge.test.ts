import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FreeRouterProvider, FREE_ROUTER_STEADY_MODEL, resetDirectRoute } from '../freerouter';
import { resetKeyPools } from '../keyPool';
import type { ChatWithToolsStreamEvent } from '../types';

// NVIDIA first; when it sends nothing for the hedge time, the same model is also asked through the gateway, and the first answer wins.

const sse = (...frames: unknown[]) => new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
const says = (text: string) => sse({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });

let hosts: string[];
let aborted: string[];

beforeEach(() => {
  hosts = [];
  aborted = [];
  vi.stubEnv('FREE_ROUTER_API_KEY', 'sk-fr-test');
  vi.stubEnv('NVIDIA_NIM_API_KEY_1', 'nvapi-a');
  vi.stubEnv('FREE_ROUTER_HEDGE_MS', '30');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const host = new URL(url).host.includes('nvidia') ? 'nvidia' : 'gateway';
    hosts.push(host);
    if (host === 'nvidia') {
      // NVIDIA accepts the request and sends nothing until the caller gives up.
      return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => {
        aborted.push('nvidia');
        reject(new DOMException('Aborted', 'AbortError'));
      }));
    }
    return says('from the gateway');
  }));
});
afterEach(() => {
  resetKeyPools();
  resetDirectRoute();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function ask(model: string) {
  const events: ChatWithToolsStreamEvent[] = [];
  for await (const event of new FreeRouterProvider({ apiKey: '' }).chatWithToolsStream({ model, messages: [{ role: 'user', content: 'hi' }], tools: [] })) events.push(event);
  return events;
}

describe('a silent NVIDIA route is hedged through the gateway', () => {
  it('answers from the gateway once NVIDIA is silent past the hedge, and aborts the NVIDIA request', async () => {
    const events = await ask(FREE_ROUTER_STEADY_MODEL);
    const final = events.find((event) => event.type === 'final');
    expect(final?.type === 'final' ? final.turn.text : '').toBe('from the gateway');
    expect(events.some((event) => event.type === 'status' && /has not answered/.test(event.message))).toBe(true);
    expect(aborted).toEqual(['nvidia']);
    expect(hosts).toEqual(['nvidia', 'gateway']);
  });

  it('does not hedge when NVIDIA answers in time', async () => {
    vi.stubEnv('FREE_ROUTER_HEDGE_MS', '5000');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      hosts.push(new URL(url).host.includes('nvidia') ? 'nvidia' : 'gateway');
      return says('from nvidia');
    }));
    const events = await ask(FREE_ROUTER_STEADY_MODEL);
    expect(events.find((event) => event.type === 'final')).toMatchObject({ turn: { text: 'from nvidia' } });
    expect(hosts).toEqual(['nvidia']);
  });

  it('leaves models without a direct route to the gateway alone', async () => {
    const events = await ask('fr-code');
    expect(events.find((event) => event.type === 'final')).toMatchObject({ turn: { text: 'from the gateway' } });
    expect(hosts).toEqual(['gateway']);
  });
});
