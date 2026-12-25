import { afterEach, describe, expect, it, vi } from 'vitest';
import { FreeRouterProvider } from '../freerouter';
import { MistralProvider } from '../mistral';
import { resetKeyPools } from '../keyPool';

// The session's prompt_cache_key is sent only to a provider known to take it, so an upstream that rejects unknown
// fields never sees it.

afterEach(() => {
  resetKeyPools();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function captureBodies(): unknown[] {
  const bodies: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ model: 'm', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return bodies;
}

const turn = { messages: [{ role: 'user', content: 'hi' }] as never, tools: [] };

describe('prompt_cache_key', () => {
  it('is sent to FreeRouter, which accepts it', async () => {
    vi.stubEnv('FREE_ROUTER_API_KEY', 'sk-fr-test');
    const bodies = captureBodies();
    await new FreeRouterProvider({ apiKey: '' }).chatWithTools({ ...turn, model: 'fr-fast', promptCacheKey: 'session-1' });
    expect(bodies[0]).toMatchObject({ prompt_cache_key: 'session-1' });
  });

  it('is not sent to a provider that has not been shown to accept it', async () => {
    vi.stubEnv('MISTRAL_API_KEY', 'sk-mistral-test');
    const bodies = captureBodies();
    await new MistralProvider({ apiKey: '' }).chatWithTools({ ...turn, model: 'mistral-small-latest', promptCacheKey: 'session-1' });
    expect(bodies[0]).not.toHaveProperty('prompt_cache_key');
  });

  it('is omitted when no key is given', async () => {
    vi.stubEnv('FREE_ROUTER_API_KEY', 'sk-fr-test');
    const bodies = captureBodies();
    await new FreeRouterProvider({ apiKey: '' }).chatWithTools({ ...turn, model: 'fr-fast' });
    expect(bodies[0]).not.toHaveProperty('prompt_cache_key');
  });
});
