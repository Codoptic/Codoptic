import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FreeRouterProvider } from '../freerouter';
import { DeepSeekProvider } from '../deepseek';
import type { ChatWithToolsStreamEvent } from '../types';
import type { EffortLevel } from '../effort';

// What the OpenAI-style request body carries for each level (the body builder is shared by FreeRouter, DeepSeek, OpenRouter).
const answer = () => new Response('data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
let bodies: Array<Record<string, unknown>>;

async function bodyFor(provider: { chatWithToolsStream: (p: never) => AsyncIterable<ChatWithToolsStreamEvent> }, model: string, effort?: EffortLevel, thinking?: 'off' | 'on') {
  bodies = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return answer();
  }));
  for await (const _event of provider.chatWithToolsStream({ model, messages: [{ role: 'user', content: 'hi' }], tools: [], effort, thinking } as never)) void _event;
  return bodies[0]!;
}

beforeEach(() => {
  vi.stubEnv('FREE_ROUTER_API_KEY', 'k');
  vi.stubEnv('DEEPSEEK_API_KEY', 'k');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the request body carries the level', () => {
  it('sends reasoning_effort for a model that takes levels', async () => {
    const body = await bodyFor(new FreeRouterProvider({ apiKey: 'k' }), 'openai/gpt-oss-120b', 'high');
    expect(body.reasoning_effort).toBe('high');
  });

  it('sends no level for a model with only a switch, at Medium', async () => {
    // A run at a level is a run that thinks (thinking on), which is how the loop sends it.
    const body = await bodyFor(new FreeRouterProvider({ apiKey: 'k' }), 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b', 'medium', 'on');
    expect(body).not.toHaveProperty('reasoning_effort');
  });

  it('sends DeepSeek\'s disable form for Off, and nothing for a silent retry with thinking off', async () => {
    const off = await bodyFor(new DeepSeekProvider({ apiKey: 'k' }), 'deepseek-v4-pro', 'off');
    expect(off.thinking).toEqual({ type: 'disabled' });
    const retry = await bodyFor(new DeepSeekProvider({ apiKey: 'k' }), 'deepseek-v4-pro', 'high', 'off');
    expect(retry).not.toHaveProperty('reasoning_effort');
  });

  it('sends nothing for Default (no level set)', async () => {
    const body = await bodyFor(new DeepSeekProvider({ apiKey: 'k' }), 'deepseek-v4-pro', undefined);
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body).not.toHaveProperty('thinking');
  });
});
