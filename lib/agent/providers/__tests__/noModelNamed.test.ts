import { afterEach, describe, expect, it, vi } from 'vitest';
import { FreeRouterProvider } from '../freerouter';

describe('a call with no model named', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('still reaches the provider, which answers for itself', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new FreeRouterProvider({ apiKey: 'test-key' });
    const events = [];
    for await (const event of provider.chatWithToolsStream({ model: '', messages: [{ role: 'user', content: 'hi' }], tools: [] })) events.push(event.type);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events).toContain('final');
  });
});
