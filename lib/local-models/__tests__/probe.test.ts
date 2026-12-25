// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalAuthError, describeOllamaModel, detectServers, inspectServer, isOllama, resetProbeCache } from '../probe';

/** A fake local server: its routes by path, and an optional key every request must present. */
interface FakeServer {
  key?: string;
  routes: Record<string, { status?: number; body?: unknown }>;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * Stands in for global fetch. An origin with no entry is nothing listening (the request rejects); a path with no route
 * is a 404, as a real server answers for routes it lacks.
 */
function fakeNetwork(servers: Record<string, FakeServer>) {
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const server = servers[url.origin];
    if (!server) throw new TypeError('fetch failed');
    if (server.key && new Headers(init?.headers).get('authorization') !== `Bearer ${server.key}`) {
      return json(401, { error: 'Unauthorized' });
    }
    const reply = server.routes[url.pathname];
    if (!reply) return json(404, { error: 'Not Found' });
    return json(reply.status ?? 200, reply.body);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** The request paths and headers a fake server saw, by origin. */
function seenBy(fetchMock: ReturnType<typeof fakeNetwork>, origin: string) {
  return fetchMock.mock.calls
    .map(([input, init]) => ({ url: new URL(String(input)), headers: new Headers(init?.headers) }))
    .filter(({ url }) => url.origin === origin);
}

const ollama = (): FakeServer => ({
  routes: {
    '/api/version': { body: { version: '0.12.4' } },
    '/api/tags': { body: { models: [{ name: 'qwen3:4b', size: 2_500_000_000 }] } },
    '/api/ps': { body: { models: [{ name: 'qwen3:4b', context_length: 4096 }] } },
    '/api/show': {
      body: { capabilities: ['completion', 'tools'], model_info: { 'qwen3.context_length': 40960, 'general.name': 'x' } },
    },
  },
});

const llamacpp = (): FakeServer => ({
  routes: {
    '/props': {
      body: {
        default_generation_settings: { n_ctx: 32768 },
        modalities: { vision: true },
        chat_template_caps: { supports_tools: true },
        build_info: 'b6123-9f2a',
      },
    },
    '/v1/models': { body: { data: [{ id: 'qwen3-4b.gguf', owned_by: 'llamacpp', meta: { n_ctx_train: 40960 } }] } },
  },
});

const lmStudioV1 = (): FakeServer => ({
  routes: {
    '/api/v1/models': {
      body: {
        models: [
          {
            type: 'llm',
            key: 'qwen3-4b',
            max_context_length: 40960,
            size_bytes: 2_600_000_000,
            capabilities: { vision: false, trained_for_tool_use: true },
            loaded_instances: [{ id: 'qwen3-4b-live', config: { context_length: 8192 } }],
          },
          { type: 'embedding', key: 'nomic-embed', max_context_length: 2048, loaded_instances: [] },
          { type: 'llm', key: 'llama-3.2-1b', max_context_length: 131072, capabilities: {}, loaded_instances: [] },
        ],
      },
    },
  },
});

const lmStudioV0 = (): FakeServer => ({
  routes: {
    '/api/v0/models': {
      body: {
        data: [
          {
            id: 'qwen2.5-7b-instruct',
            type: 'llm',
            state: 'loaded',
            loaded_context_length: 4096,
            max_context_length: 32768,
            capabilities: ['tool_use'],
          },
          { id: 'text-embedding', type: 'embeddings', state: 'not-loaded' },
          { id: 'qwen2-vl', type: 'vlm', state: 'not-loaded', max_context_length: 8192 },
        ],
      },
    },
  },
});

const vllm = (): FakeServer => ({
  routes: {
    '/v1/models': { body: { data: [{ id: 'Qwen/Qwen3-4B', owned_by: 'vllm', max_model_len: 32768 }] } },
    '/version': { body: { version: '0.11.0' } },
  },
});

const genericOpenAi = (owner?: string): FakeServer => ({
  routes: {
    '/v1/models': { body: { data: [{ id: 'some-model', ...(owner ? { owned_by: owner } : {}) }] } },
  },
});

beforeEach(() => {
  resetProbeCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('inspectServer: detection per runtime', () => {
  it('detects Ollama from /api/version, /api/tags, /api/ps and /api/show', async () => {
    fakeNetwork({ 'http://localhost:11434': ollama() });
    const server = await inspectServer('http://localhost:11434/v1');
    expect(server).toMatchObject({
      runtime: 'ollama',
      label: 'Ollama',
      baseUrl: 'http://localhost:11434/v1',
      version: '0.12.4',
    });
    expect(server?.models).toEqual([
      {
        id: 'qwen3:4b',
        maxContext: 40960,
        tools: true,
        vision: false,
        thinking: false,
        sizeBytes: 2_500_000_000,
        loaded: true,
        contextWindow: 4096,
      },
    ]);
  });

  it('detects llama.cpp from /props, reading its window, vision and tool support', async () => {
    fakeNetwork({ 'http://localhost:8080': llamacpp() });
    const server = await inspectServer('http://localhost:8080/v1');
    expect(server?.runtime).toBe('llamacpp');
    expect(server?.version).toBe('b6123-9f2a');
    expect(server?.models).toEqual([
      { id: 'qwen3-4b.gguf', contextWindow: 32768, maxContext: 40960, tools: true, vision: true, loaded: true },
    ]);
  });

  it('detects LM Studio from /api/v1/models, skipping embedding models and using the loaded instance', async () => {
    fakeNetwork({ 'http://localhost:1234': lmStudioV1() });
    const server = await inspectServer('http://localhost:1234/v1');
    expect(server?.runtime).toBe('lmstudio');
    expect(server?.label).toBe('LM Studio');
    expect(server?.models).toHaveLength(2);
    expect(server?.models[0]).toMatchObject({
      id: 'qwen3-4b-live',
      contextWindow: 8192,
      maxContext: 40960,
      tools: true,
      vision: false,
      sizeBytes: 2_600_000_000,
      loaded: true,
    });
    expect(server?.models[1]).toMatchObject({ id: 'llama-3.2-1b', loaded: false, vision: false });
    expect(server?.models[1]?.contextWindow).toBeUndefined();
    expect(server?.models[1]).not.toHaveProperty('tools');
  });

  it('falls through to LM Studio /api/v0/models when /api/v1/models answers 200 with an error body', async () => {
    fakeNetwork({
      'http://localhost:1234': {
        routes: {
          '/api/v1/models': { body: { error: 'Unexpected endpoint' } },
          ...lmStudioV0().routes,
        },
      },
    });
    const server = await inspectServer('http://localhost:1234/v1');
    expect(server?.runtime).toBe('lmstudio');
    expect(server?.models).toEqual([
      { id: 'qwen2.5-7b-instruct', contextWindow: 4096, maxContext: 32768, tools: true, vision: false, loaded: true },
      { id: 'qwen2-vl', maxContext: 8192, vision: true, loaded: false },
    ]);
  });

  it('detects vLLM from owned_by, reading max_model_len and the /version route', async () => {
    fakeNetwork({ 'http://localhost:8000': vllm() });
    const server = await inspectServer('http://localhost:8000/v1');
    expect(server).toMatchObject({ runtime: 'vllm', label: 'vLLM', version: '0.11.0' });
    expect(server?.models).toEqual([{ id: 'Qwen/Qwen3-4B', contextWindow: 32768, loaded: true }]);
  });

  it('identifies a generic OpenAI-compatible server by owner, and Jan by its port', async () => {
    fakeNetwork({
      'http://localhost:9999': genericOpenAi('acme'),
      'http://localhost:1337': genericOpenAi(),
    });
    const generic = await inspectServer('http://localhost:9999/v1');
    expect(generic).toMatchObject({ runtime: 'openai-compatible', label: 'OpenAI-compatible server' });
    expect(generic?.version).toBeUndefined();

    const jan = await inspectServer('http://localhost:1337/v1');
    expect(jan).toMatchObject({ runtime: 'jan', label: 'Jan' });
  });

  it('returns null when nothing there speaks a model API', async () => {
    fakeNetwork({ 'http://localhost:9999': { routes: {} } });
    expect(await inspectServer('http://localhost:9999/v1')).toBeNull();
  });

  it('returns null when nothing is listening at the address', async () => {
    fakeNetwork({});
    expect(await inspectServer('http://localhost:11434/v1')).toBeNull();
  });

  it('throws LocalAuthError when the server answers 401 and no key was given', async () => {
    fakeNetwork({ 'http://10.0.0.5:1234': { key: 'sk-lan', ...lmStudioV1() } });
    const error = await inspectServer('http://10.0.0.5:1234/v1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LocalAuthError);
    expect((error as LocalAuthError).status).toBe(401);
  });

  it('answers the server when the right key is given', async () => {
    fakeNetwork({ 'http://10.0.0.5:1234': { key: 'sk-lan', ...lmStudioV1() } });
    const server = await inspectServer('http://10.0.0.5:1234/v1', { apiKey: 'sk-lan' });
    expect(server?.runtime).toBe('lmstudio');
  });
});

describe('isOllama', () => {
  it('is true for Ollama and caches the yes, so a second call makes no request', async () => {
    const fetchMock = fakeNetwork({ 'http://localhost:11434': ollama() });
    expect(await isOllama('http://localhost:11434/v1')).toBe(true);
    const after = fetchMock.mock.calls.length;
    expect(after).toBeGreaterThan(0);
    expect(await isOllama('http://localhost:11434/v1')).toBe(true);
    expect(fetchMock.mock.calls.length).toBe(after);
  });

  it('is false for llama.cpp, which is ruled out by /props before /api/version is asked', async () => {
    const fetchMock = fakeNetwork({ 'http://localhost:8080': llamacpp() });
    expect(await isOllama('http://localhost:8080/v1')).toBe(false);
    expect(seenBy(fetchMock, 'http://localhost:8080').map(({ url }) => url.pathname)).not.toContain('/api/version');
  });

  it('does not cache a no, so a server that starts later is found', async () => {
    const servers: Record<string, FakeServer> = {};
    fakeNetwork(servers);
    expect(await isOllama('http://localhost:11434/v1')).toBe(false);
    servers['http://localhost:11434'] = ollama();
    expect(await isOllama('http://localhost:11434/v1')).toBe(true);
  });
});

describe('describeOllamaModel', () => {
  it('POSTs the model name to /api/show and reads its training context and capabilities', async () => {
    const fetchMock = fakeNetwork({ 'http://localhost:11434': ollama() });
    const model = await describeOllamaModel('http://localhost:11434/v1', 'qwen3:4b');
    expect(model).toEqual({ id: 'qwen3:4b', maxContext: 40960, tools: true, vision: false, thinking: false });
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ model: 'qwen3:4b' });
  });

  it('returns null when the server has no model_info for the model', async () => {
    fakeNetwork({ 'http://localhost:11434': { routes: { '/api/show': { status: 404, body: { error: 'not found' } } } } });
    expect(await describeOllamaModel('http://localhost:11434/v1', 'missing')).toBeNull();
  });
});

describe('detectServers', () => {
  it('sends Authorization only to the extra address, never to the default ports', async () => {
    const fetchMock = fakeNetwork({
      'http://localhost:11434': ollama(),
      'http://localhost:1234': { key: 'sk-local', ...lmStudioV1() },
      'http://10.0.0.5:1234': { key: 'sk-lan', ...lmStudioV1() },
    });

    const found = await detectServers(['http://10.0.0.5:1234/v1'], { apiKey: 'sk-lan' });

    const lan = seenBy(fetchMock, 'http://10.0.0.5:1234');
    expect(lan.length).toBeGreaterThan(0);
    for (const { headers } of lan) expect(headers.get('authorization')).toBe('Bearer sk-lan');

    for (const origin of ['http://localhost:11434', 'http://localhost:1234']) {
      for (const { headers } of seenBy(fetchMock, origin)) expect(headers.get('authorization')).toBeNull();
    }

    // The addresses the person typed are listed first, then the defaults.
    expect(found.map((server) => [server.runtime, server.baseUrl])).toEqual([
      ['lmstudio', 'http://10.0.0.5:1234/v1'],
      ['ollama', 'http://localhost:11434/v1'],
    ]);
  });

  it('probes a server once when the typed address names the same host as a default', async () => {
    const fetchMock = fakeNetwork({ 'http://localhost:11434': ollama() });
    const found = await detectServers(['http://127.0.0.1:11434/v1']);
    expect(found.filter((server) => server.runtime === 'ollama')).toHaveLength(1);
    const versionAsks = seenBy(fetchMock, 'http://localhost:11434').filter(({ url }) => url.pathname === '/api/version');
    expect(versionAsks).toHaveLength(1);
  });

  it('finds nothing and does not throw when no default port is listening', async () => {
    fakeNetwork({});
    expect(await detectServers()).toEqual([]);
  });
});

describe('probe limits', () => {
  it('asks a silent address once, not once per runtime route', async () => {
    const fetchMock = fakeNetwork({});
    expect(await inspectServer('http://127.0.0.1:9999/v1')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up on a reply far larger than any model list', async () => {
    fakeNetwork({ 'http://127.0.0.1:9999': { routes: { '/v1/models': { body: { data: [{ id: 'x'.repeat(6_000_000) }] } } } } });
    expect(await inspectServer('http://127.0.0.1:9999/v1')).toBeNull();
  });
});
