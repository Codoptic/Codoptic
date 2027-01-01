// @vitest-environment node
/** A local server that takes tool calls as JSON says so before the whole reply arrives, so the watcher does not wait in silence. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalModelProvider, resetToolRefusals } from '../local';
import { resetPreparedModels } from '@/lib/local-models/prepare';
import { resetProbeCache } from '@/lib/local-models/probe';
import type { ChatWithToolsParams, ChatWithToolsStreamEvent, ToolSpec } from '../types';

const BASE = 'http://localhost:8000/v1';
const MODEL = 'Qwen/Qwen3-4B';
const READ_FILE: ToolSpec = { name: 'read_file', description: 'Read a file', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } };
const REFUSAL = '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set';
const SHIM_WORDS = 'This server takes tool calls as JSON, so the reply comes all at once.';
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

function fakeServer() {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === '/v1/models') return json({ object: 'list', data: [{ id: MODEL, object: 'model', owned_by: 'vllm', max_model_len: 32_768 }] });
    if (path === '/version') return json({ version: '0.10.0' });
    if (path === '/v1/chat/completions') {
      if (body.tools) return new Response(REFUSAL, { status: 400 });
      return json({ choices: [{ message: { content: '{"thought":"read it","tool":"read_file","input":{"path":"a.ts"}}' } }] });
    }
    return json({ error: 'not found' }, 404);
  }));
}

const params = (): ChatWithToolsParams => ({ model: MODEL, messages: [{ role: 'user', content: 'Read a.ts' }], tools: [READ_FILE] });
async function collect(events: AsyncIterable<ChatWithToolsStreamEvent>): Promise<ChatWithToolsStreamEvent[]> {
  const out: ChatWithToolsStreamEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

beforeEach(() => {
  resetProbeCache();
  resetPreparedModels();
  resetToolRefusals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a server that takes tool calls as JSON', () => {
  it('says the reply comes all at once before the final reply, the first time it is refused', async () => {
    fakeServer();
    const events = await collect(new LocalModelProvider({ apiKey: '', endpoint: BASE }).chatWithToolsStream(params()));
    const statuses = events.filter((event) => event.type === 'status').map((event) => (event as { message: string }).message);
    expect(statuses).toContain(SHIM_WORDS);
    expect(statuses.indexOf(SHIM_WORDS)).toBeLessThan(events.findIndex((event) => event.type === 'final'));
  });

  it('says it again on the next turn, which goes straight to the JSON form', async () => {
    fakeServer();
    const provider = new LocalModelProvider({ apiKey: '', endpoint: BASE });
    await collect(provider.chatWithToolsStream(params()));
    const events = await collect(provider.chatWithToolsStream(params()));
    expect(events[0]).toEqual({ type: 'status', message: SHIM_WORDS });
    expect(events.at(-1)?.type).toBe('final');
  });
});
