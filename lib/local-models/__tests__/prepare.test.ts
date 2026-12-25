// @vitest-environment node
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const registry = vi.hoisted(() => ({ setContextWindow: vi.fn(), setModelImageInput: vi.fn() }));
vi.mock('@/lib/code-space/runtime/contextWindowManager', () => ({ setContextWindow: registry.setContextWindow }));
vi.mock('@/lib/agent/providers/vision', () => ({ setModelImageInput: registry.setModelImageInput }));

import { autoContextWindow, prepareLocalModel, resetPreparedModels } from '../prepare';
import { resetProbeCache } from '../probe';

const GIB = 1024 ** 3;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Fake servers by origin; an origin with no entry is nothing listening. */
function fakeNetwork(servers: Record<string, Record<string, unknown>>) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const routes = servers[url.origin];
    if (!routes) throw new TypeError('fetch failed');
    return url.pathname in routes ? json(200, routes[url.pathname]) : json(404, { error: 'Not Found' });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const ollamaRoutes = {
  '/api/version': { version: '0.12.4' },
  '/api/tags': { models: [{ name: 'qwen3:4b', size: 2_500_000_000 }] },
  '/api/ps': { models: [] },
  '/api/show': { capabilities: ['completion', 'tools'], model_info: { 'qwen3.context_length': 40960 } },
};

const llamaRoutes = {
  '/props': {
    default_generation_settings: { n_ctx: 32768 },
    modalities: { vision: true },
    build_info: 'b6123',
  },
  '/v1/models': { data: [{ id: 'qwen3-4b.gguf', owned_by: 'llamacpp' }] },
};

beforeEach(() => {
  vi.clearAllMocks();
  resetPreparedModels();
  resetProbeCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('autoContextWindow', () => {
  it('sizes the window by memory tier: 16k under 16 GiB, 32k from 16 GiB, 64k from 32 GiB', () => {
    expect(autoContextWindow(undefined, 8 * GIB)).toBe(16_384);
    expect(autoContextWindow(undefined, 15.9 * GIB)).toBe(16_384);
    expect(autoContextWindow(undefined, 16 * GIB)).toBe(32_768);
    expect(autoContextWindow(undefined, 31.9 * GIB)).toBe(32_768);
    expect(autoContextWindow(undefined, 32 * GIB)).toBe(65_536);
    expect(autoContextWindow(undefined, 48 * GIB)).toBe(65_536);
  });

  it('never asks for more than the model was trained for', () => {
    expect(autoContextWindow(8_192, 64 * GIB)).toBe(8_192);
    expect(autoContextWindow(40_960, 64 * GIB)).toBe(40_960);
    expect(autoContextWindow(100_000, 8 * GIB)).toBe(16_384);
  });

  it('reads the machine memory when none is given', () => {
    vi.spyOn(os, 'totalmem').mockReturnValue(20 * GIB);
    expect(autoContextWindow(undefined)).toBe(32_768);
  });
});

describe('prepareLocalModel', () => {
  it('asks Ollama for the automatic window, capped at the trained context, and registers it', async () => {
    vi.spyOn(os, 'totalmem').mockReturnValue(16 * GIB);
    fakeNetwork({ 'http://localhost:11434': ollamaRoutes });

    const facts = await prepareLocalModel({ baseUrl: 'http://localhost:11434', model: 'qwen3:4b' });

    expect(facts).toMatchObject({ ollama: true, contextWindow: 32_768, model: { id: 'qwen3:4b', maxContext: 40960 } });
    expect(registry.setContextWindow).toHaveBeenCalledWith('qwen3:4b', 32_768);
    expect(registry.setModelImageInput).toHaveBeenCalledWith('qwen3:4b', false);
  });

  it('uses the window the person set for Ollama over the automatic one', async () => {
    vi.spyOn(os, 'totalmem').mockReturnValue(64 * GIB);
    fakeNetwork({ 'http://localhost:11434': ollamaRoutes });

    const facts = await prepareLocalModel({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:4b', contextWindow: 8_192 });

    expect(facts.contextWindow).toBe(8_192);
    expect(registry.setContextWindow).toHaveBeenCalledWith('qwen3:4b', 8_192);
  });

  it('takes llama.cpp\'s real window over the one the person typed, and its vision flag', async () => {
    fakeNetwork({ 'http://localhost:8080': llamaRoutes });

    const facts = await prepareLocalModel({ baseUrl: 'http://localhost:8080', model: 'qwen3-4b.gguf', contextWindow: 4_096 });

    expect(facts).toMatchObject({ ollama: false, contextWindow: 32_768, model: { id: 'qwen3-4b.gguf', vision: true } });
    expect(registry.setContextWindow).toHaveBeenCalledWith('qwen3-4b.gguf', 32_768);
    expect(registry.setModelImageInput).toHaveBeenCalledWith('qwen3-4b.gguf', true);
  });

  it('uses the only model a server lists when the name does not match', async () => {
    fakeNetwork({ 'http://localhost:8080': llamaRoutes });
    const facts = await prepareLocalModel({ baseUrl: 'http://localhost:8080/v1', model: 'some-alias' });
    expect(facts.model?.id).toBe('qwen3-4b.gguf');
  });

  it('falls back to the typed window when several models are listed and none matches', async () => {
    fakeNetwork({
      'http://localhost:8080': {
        ...llamaRoutes,
        '/v1/models': { data: [{ id: 'a.gguf' }, { id: 'b.gguf' }] },
      },
    });
    const facts = await prepareLocalModel({ baseUrl: 'http://localhost:8080/v1', model: 'c.gguf', contextWindow: 8_192 });
    expect(facts.model).toBeUndefined();
    expect(facts.contextWindow).toBe(8_192);
    expect(registry.setContextWindow).toHaveBeenCalledWith('c.gguf', 8_192);
  });

  it('reports nothing and registers nothing when no server answers', async () => {
    fakeNetwork({});
    const facts = await prepareLocalModel({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:4b' });
    expect(facts).toEqual({ ollama: false });
    expect(registry.setContextWindow).not.toHaveBeenCalled();
    expect(registry.setModelImageInput).not.toHaveBeenCalled();
  });

  it('does not remember an answer from a server that described nothing, so it is asked again', async () => {
    const fetchMock = fakeNetwork({});
    await prepareLocalModel({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:4b' });
    const first = fetchMock.mock.calls.length;

    fakeNetwork({ 'http://localhost:11434': ollamaRoutes });
    const facts = await prepareLocalModel({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:4b' });

    expect(first).toBeGreaterThan(0);
    expect(facts.ollama).toBe(true);
  });

  it('answers a repeat call for the same model from its cache, but still registers the window', async () => {
    vi.spyOn(os, 'totalmem').mockReturnValue(16 * GIB);
    const fetchMock = fakeNetwork({ 'http://localhost:11434': ollamaRoutes });

    await prepareLocalModel({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:4b' });
    const afterFirst = fetchMock.mock.calls.length;
    const second = await prepareLocalModel({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:4b' });

    expect(fetchMock.mock.calls.length).toBe(afterFirst);
    expect(second.contextWindow).toBe(32_768);
    expect(registry.setContextWindow).toHaveBeenCalledTimes(2);
  });

  it('asks again after resetPreparedModels', async () => {
    const fetchMock = fakeNetwork({ 'http://localhost:11434': ollamaRoutes });
    await prepareLocalModel({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:4b' });
    const afterFirst = fetchMock.mock.calls.length;

    resetPreparedModels();
    resetProbeCache();
    await prepareLocalModel({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:4b' });

    expect(fetchMock.mock.calls.length).toBeGreaterThan(afterFirst);
  });
});
