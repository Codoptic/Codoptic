import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyPools } from '@/lib/agent/providers/keyPool';
import { deepResearchStream, parseEventStream } from '../client';

const BASE = 'https://freerouter.test/v1';
let saved: string | undefined;
beforeEach(() => {
  saved = process.env.FREE_ROUTER_API_KEY;
  process.env.FREE_ROUTER_API_KEY = 'fr-key';
  process.env.FREE_ROUTER_BASE_URL = BASE;
  resetKeyPools();
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetKeyPools();
  if (saved === undefined) delete process.env.FREE_ROUTER_API_KEY;
  else process.env.FREE_ROUTER_API_KEY = saved;
});

const sse = (text: string) => new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });

describe('parseEventStream', () => {
  it('reads named events with JSON data, skips comments, and keeps non-JSON data as text', () => {
    const events = parseEventStream(': ping\n\nevent: plan\ndata: {"n":2}\n\nevent: note\ndata: plain text\n\n');
    expect(events).toEqual([
      { event: 'plan', data: { n: 2 } },
      { event: 'note', data: 'plain text' },
    ]);
  });
});

describe('deepResearchStream', () => {
  it('reports each step and returns the result object', async () => {
    const body = [
      'event: plan\ndata: {"questions":2}\n\n',
      'event: search\ndata: {"query":"q"}\n\n',
      'event: result\ndata: {"id":"r1","query":"q","depth":"quick","report":"R [1].","sources":[{"id":1,"url":"https://a.test","title":"A"}]}\n\n',
    ].join('');
    const fetchMock = vi.fn(async () => sse(body));
    vi.stubGlobal('fetch', fetchMock);
    const seen: string[] = [];
    const res = await deepResearchStream({ query: 'q', depth: 'quick' }, (ev) => {
      seen.push(ev.event);
    });
    expect(seen).toEqual(['plan', 'search']);
    expect(res.report).toBe('R [1].');
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toEqual({ query: 'q', depth: 'quick', stream: true });
  });

  it('turns a failure event into an error with its code, and does not retry it on another key', async () => {
    process.env.FREE_ROUTER_API_KEY_1 = 'fr-second';
    resetKeyPools();
    const fetchMock = vi.fn(async () => sse('event: failure\ndata: {"id":"r2","code":"research_failed","message":"no report"}\n\n'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(deepResearchStream({ query: 'q' }, () => undefined)).rejects.toMatchObject({ code: 'research_failed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    delete process.env.FREE_ROUTER_API_KEY_1;
  });

  it('fails when the stream ends without a result', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sse('event: plan\ndata: {}\n\n')));
    await expect(deepResearchStream({ query: 'q' }, () => undefined)).rejects.toThrow('ended without a report');
  });

  it('passes a refusal such as 429 through with its status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 429 })));
    await expect(deepResearchStream({ query: 'q' }, () => undefined)).rejects.toMatchObject({ status: 429 });
  });
});
