// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalModelProvider, resetToolRefusals, withoutThinking } from '../local';
import { resolveProviderEndpoint } from '../credentials';
import { resetPreparedModels } from '@/lib/local-models/prepare';
import { resetProbeCache } from '@/lib/local-models/probe';
import type { ChatWithToolsParams, ChatWithToolsStreamEvent, ToolSpec } from '../types';

const BASE = 'http://localhost:8000/v1';
const MODEL = 'Qwen/Qwen3-4B';

const READ_FILE: ToolSpec = {
  name: 'read_file',
  description: 'Read a file',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
};

/** The refusal a vLLM server gives when `tools` arrives without its parser flags. */
const VLLM_TOOLS_REFUSAL =
  '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set';

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/** Server-sent events, as /v1/chat/completions streams them. */
const sse = (chunks: unknown[]) =>
  new Response(
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

const answer = (text: string) => sse([{ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }]);
/** A plain (non-streamed) reply carrying a shim decision: the JSON the tool shim asks the model for. */
const shimReply = (text: string) => json({ choices: [{ message: { content: text } }] });
const SHIM_READ = '{"thought":"read it","tool":"read_file","input":{"path":"a.ts"}}';

interface Sent {
  url: string;
  body: any;
}

/**
 * A fake vLLM-style OpenAI server behind global fetch. Only /v1/models and /v1/chat/completions answer, as in vLLM.
 * `chat` receives every completion request; it can read `body.tools` and `body.stream` to tell the two apart.
 */
function fakeVllm(chat: (body: any) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (path === '/v1/models') {
        return json({ object: 'list', data: [{ id: MODEL, object: 'model', owned_by: 'vllm', max_model_len: 32_768 }] });
      }
      if (path === '/version') return json({ version: '0.10.0' });
      if (path === '/v1/chat/completions') {
        sent.push({ url, body });
        return chat(body);
      }
      return json({ error: 'not found' }, 404);
    }),
  );
  return {
    sent,
    completions: () => sent,
    toolRequests: () => sent.filter((request) => request.body.tools !== undefined),
  };
}

const params = (over: Partial<ChatWithToolsParams> = {}): ChatWithToolsParams => ({
  model: MODEL,
  messages: [{ role: 'user', content: 'Read a.ts' }],
  tools: [],
  ...over,
});

const provider = (over: { temperature?: number; apiKey?: string } = {}) =>
  new LocalModelProvider({ apiKey: over.apiKey ?? '', endpoint: BASE, temperature: over.temperature });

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
  vi.restoreAllMocks();
  resetProbeCache();
  resetPreparedModels();
  resetToolRefusals();
});

describe('OpenAI-compatible local request body', () => {
  it('sends temperature only when one is set', async () => {
    const server = fakeVllm(() => answer('ok'));
    await collect(provider({ temperature: 0.2 }).chatWithToolsStream(params()));
    await collect(provider().chatWithToolsStream(params()));

    const withTemp = server.completions()[0]!;
    const withoutTemp = server.completions()[1]!;
    expect(withTemp.body.temperature).toBe(0.2);
    expect(withoutTemp.body).not.toHaveProperty('temperature');
  });

  it('sends temperature on a non-streamed chat when one is set', async () => {
    const server = fakeVllm(() => json({ choices: [{ message: { content: 'ok' } }] }));
    await provider({ temperature: 0 }).chat({ model: MODEL, messages: [{ role: 'user', content: 'hi' }] });
    expect(server.completions()[0]!.body.temperature).toBe(0);
  });
});

describe('native tool calls refused by the server', () => {
  it('falls back to the JSON shim and names the vLLM flag to set', async () => {
    const server = fakeVllm((body) => {
      if (body.tools) return new Response(VLLM_TOOLS_REFUSAL, { status: 400 });
      return shimReply(SHIM_READ);
    });
    const events = await collect(provider().chatWithToolsStream(params({ tools: [READ_FILE] })));

    const status = events.find((event) => event.type === 'status');
    expect(status).toMatchObject({ type: 'status' });
    expect((status as { message: string }).message).toContain('--enable-auto-tool-choice');
    expect((status as { message: string }).message).toContain('--tool-call-parser');

    const final = events.at(-1);
    expect(final?.type).toBe('final');
    expect(final?.type === 'final' && final.turn.toolCalls).toEqual([
      expect.objectContaining({ name: 'read_file', input: { path: 'a.ts' } }),
    ]);
    expect(server.toolRequests()).toHaveLength(1);
  });

  it('remembers the refusal, so the next turn goes straight to the shim', async () => {
    const server = fakeVllm((body) => {
      if (body.tools) return new Response(VLLM_TOOLS_REFUSAL, { status: 400 });
      return shimReply(SHIM_READ);
    });
    await collect(provider().chatWithToolsStream(params({ tools: [READ_FILE] })));
    const second = await collect(provider().chatWithToolsStream(params({ tools: [READ_FILE] })));

    // The second turn is not asked for native tools again, and the shim answers it.
    expect(server.toolRequests()).toHaveLength(1);
    expect(second.at(-1)).toMatchObject({ type: 'final', turn: { toolCalls: [expect.objectContaining({ name: 'read_file' })] } });
  });

  it('does not fall back on a 401, and surfaces the error', async () => {
    const server = fakeVllm((body) => {
      if (body.tools) return new Response('invalid api key', { status: 401 });
      return shimReply(SHIM_READ);
    });

    await expect(collect(provider().chatWithToolsStream(params({ tools: [READ_FILE] })))).rejects.toThrow('401');
    expect(server.toolRequests()).toHaveLength(1);
    expect(server.completions().filter((request) => request.body.tools === undefined)).toHaveLength(0);
  });

  it('does not fall back on a 500 that is only a timeout, and surfaces the error', async () => {
    const server = fakeVllm((body) => {
      if (body.tools) return new Response('upstream request timed out', { status: 500 });
      return shimReply(SHIM_READ);
    });

    await expect(collect(provider().chatWithToolsStream(params({ tools: [READ_FILE] })))).rejects.toThrow('500');
    expect(server.completions().filter((request) => request.body.tools === undefined)).toHaveLength(0);
  });
});

describe('withoutThinking', () => {
  it('removes a leading thinking block and keeps the answer', () => {
    expect(withoutThinking('<think>plan the edit first</think>\n\nThe answer.')).toBe('The answer.');
  });

  it('leaves text with no thinking block as it is', () => {
    expect(withoutThinking('  Plain answer  ')).toBe('  Plain answer  ');
  });

  it('is applied to a plain chat reply from the server', async () => {
    fakeVllm(() => json({ choices: [{ message: { content: '<think>hidden</think>\nVisible' } }] }));
    await expect(provider().chat({ model: MODEL, messages: [{ role: 'user', content: 'hi' }] })).resolves.toBe('Visible');
  });
});

describe('resolveProviderEndpoint for a local server', () => {
  const none: Record<string, string | undefined> = {};

  it('allows a keyless private LAN address for the local provider', () => {
    for (const endpoint of ['http://10.0.0.5:8000/v1', 'http://172.16.4.2:8000/v1', 'http://172.31.255.1:8000/v1', 'http://192.168.1.20:1234/v1']) {
      expect(resolveProviderEndpoint('local', endpoint, undefined, none)).toEqual({ ok: true, endpoint });
    }
  });

  it('keeps loopback and *.local names allowed for the local provider', () => {
    expect(resolveProviderEndpoint('local', 'http://localhost:8000/v1', undefined, none)).toEqual({ ok: true, endpoint: 'http://localhost:8000/v1' });
    expect(resolveProviderEndpoint('local', 'http://gpu-box.local:8000/v1', undefined, none)).toEqual({
      ok: true,
      endpoint: 'http://gpu-box.local:8000/v1',
    });
  });

  it('refuses the keyless private address when the server holds LOCAL_MODEL_API_KEY', () => {
    const env = { LOCAL_MODEL_API_KEY: 'server-secret' };
    const result = resolveProviderEndpoint('local', 'http://192.168.1.20:8000/v1', undefined, env);
    expect(result.ok).toBe(false);
  });

  it('refuses the keyless private address when the server holds LOCAL_MODEL_API_KEY_1', () => {
    const env = { LOCAL_MODEL_API_KEY_1: 'server-secret' };
    const result = resolveProviderEndpoint('local', 'http://10.0.0.5:8000/v1', undefined, env);
    expect(result.ok).toBe(false);
  });

  it('still allows the private address when the server key variable is empty', () => {
    const env = { LOCAL_MODEL_API_KEY: '   ' };
    expect(resolveProviderEndpoint('local', 'http://10.0.0.5:8000/v1', undefined, env).ok).toBe(true);
  });

  it('refuses a public host with no key', () => {
    const result = resolveProviderEndpoint('local', 'https://models.example.com/v1', undefined, none);
    expect(result.ok).toBe(false);
  });

  it('refuses 172.32.x.x and 192.169.x.x, which are outside the private ranges', () => {
    expect(resolveProviderEndpoint('local', 'http://172.32.0.5:8000/v1', undefined, none).ok).toBe(false);
    expect(resolveProviderEndpoint('local', 'http://192.169.1.1:8000/v1', undefined, none).ok).toBe(false);
  });

  it('refuses a hostname that only starts with a private address', () => {
    expect(resolveProviderEndpoint('local', 'http://10.evil.com:8000/v1', undefined, none).ok).toBe(false);
  });

  it('keeps the keyless LAN exception to the local provider', () => {
    expect(resolveProviderEndpoint('freerouter', 'http://10.0.0.5:8000/v1', undefined, none).ok).toBe(false);
    expect(resolveProviderEndpoint('openai', 'http://192.168.1.20:8000/v1', undefined, none).ok).toBe(false);
  });

  it('lets a caller who sends their own key pick the host', () => {
    expect(resolveProviderEndpoint('local', 'https://models.example.com/v1', 'caller-key', none)).toEqual({
      ok: true,
      endpoint: 'https://models.example.com/v1',
    });
  });
});
