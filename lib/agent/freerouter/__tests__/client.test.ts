import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FREE_ROUTER_DEFAULT_BASE_URL } from '@/lib/agent/providers/freerouter';
import { NVIDIA_NIM_DEFAULT_BASE_URL } from '@/lib/agent/providers/nvidia';
import { resetKeyPools } from '@/lib/agent/providers/keyPool';
import {
  analyzeImages,
  decide,
  deepResearch,
  embed,
  extractUrl,
  freeRouterBaseUrl,
  freeRouterConfigured,
  generateImage,
  IMAGE_MODELS,
  listModels,
  ocrDocument,
  rerank,
  translate,
  webSearch,
} from '@/lib/agent/freerouter/client';

/* ------------------------------------------------------------------ hermetic env and fetch */

const BASE = 'https://freerouter.test/v1';
const NIM_BASE = 'https://nim.test/v1';

const ENV_NAMES = [
  'FREE_ROUTER_BASE_URL',
  'FREE_ROUTER_API_KEY',
  'FREEROUTER_API_KEY',
  'NVIDIA_NIM_API_KEY',
  'NVIDIA_API_KEY',
  'NVIDIA_NIM_BASE_URL',
  'NVIDIA_NIM_VISION_MODEL',
  'FREE_ROUTER_MAX_CONCURRENCY_PER_KEY',
  ...Array.from({ length: 32 }, (_, i) => `FREE_ROUTER_API_KEY_${i + 1}`),
  ...Array.from({ length: 32 }, (_, i) => `FREEROUTER_API_KEY_${i + 1}`),
  ...Array.from({ length: 32 }, (_, i) => `NVIDIA_NIM_API_KEY_${i + 1}`),
];

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));
  for (const name of ENV_NAMES) delete process.env[name];
  process.env.FREE_ROUTER_BASE_URL = BASE;
  process.env.FREE_ROUTER_API_KEY = 'test-key';
  resetKeyPools();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetKeyPools();
  for (const name of ENV_NAMES) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
});

/** Use the given keys as the FreeRouter pool, in slot order. */
function setFreeRouterKeys(...keys: string[]): void {
  const [first, ...rest] = keys;
  process.env.FREE_ROUTER_API_KEY = first;
  for (const name of ENV_NAMES.filter((n) => n.startsWith('FREE_ROUTER_API_KEY_'))) delete process.env[name];
  rest.forEach((key, i) => {
    process.env[`FREE_ROUTER_API_KEY_${i + 1}`] = key;
  });
  resetKeyPools();
}

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function stubFetch(handler: Handler) {
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => handler(String(input), init ?? {}));
  vi.stubGlobal('fetch', fn);
  return fn;
}
type FetchMock = ReturnType<typeof stubFetch>;

const urlOf = (fn: FetchMock, i = 0) => String(fn.mock.calls[i]?.[0]);
const initOf = (fn: FetchMock, i = 0) => fn.mock.calls[i]![1]!;
const bodyOf = (fn: FetchMock, i = 0) => JSON.parse(String(initOf(fn, i).body));
const authOf = (fn: FetchMock, i = 0) => (initOf(fn, i).headers as Record<string, string>).Authorization;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/* ------------------------------------------------------------------ configuration */

describe('configuration', () => {
  it('strips trailing slashes from FREE_ROUTER_BASE_URL', () => {
    process.env.FREE_ROUTER_BASE_URL = 'https://fr.example.test/v1///';
    expect(freeRouterBaseUrl()).toBe('https://fr.example.test/v1');
  });

  it('falls back to the default base URL when none is set', () => {
    delete process.env.FREE_ROUTER_BASE_URL;
    expect(freeRouterBaseUrl()).toBe(FREE_ROUTER_DEFAULT_BASE_URL.replace(/\/+$/, ''));
  });

  it('is configured with a numbered slot alone and not configured with no keys', () => {
    delete process.env.FREE_ROUTER_API_KEY;
    resetKeyPools();
    expect(freeRouterConfigured()).toBe(false);
    process.env.FREE_ROUTER_API_KEY_3 = 'test-key-3';
    resetKeyPools();
    expect(freeRouterConfigured()).toBe(true);
  });

  it('refuses every call with a 401 and makes no request when unconfigured', async () => {
    delete process.env.FREE_ROUTER_API_KEY;
    resetKeyPools();
    const fetchMock = stubFetch(() => json({}));
    await expect(extractUrl('https://example.com')).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining('FREE_ROUTER_API_KEY'),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ request construction */

describe('request construction', () => {
  it('posts search requests with a bearer key and clamps the inputs', async () => {
    const fetchMock = stubFetch(() => json({ id: 's', model: 'exa/search', data: [] }));
    await webSearch({ query: 'q'.repeat(2500), model: 'exa/search', numResults: 99, readResults: 9, readMaxChars: 100 });
    expect(urlOf(fetchMock)).toBe(`${BASE}/search`);
    expect(initOf(fetchMock).method).toBe('POST');
    expect(authOf(fetchMock)).toBe('Bearer test-key');
    expect((initOf(fetchMock).headers as Record<string, string>)['Content-Type']).toBe('application/json');
    const body = bodyOf(fetchMock);
    expect(body.query).toHaveLength(2000);
    expect(body).toMatchObject({ model: 'exa/search', num_results: 10, read_results: 5, read_max_chars: 1000 });
  });

  it('prefers include_domains over exclude_domains and maps firecrawl text to highlights', async () => {
    const fetchMock = stubFetch(() => json({ id: 's', model: 'x', data: [] }));
    await webSearch({ query: 'q', model: 'firecrawl/search', includeDomains: ['a.test'], excludeDomains: ['b.test'], contents: 'text', startPublishedDate: '2026-01-01' });
    const body = bodyOf(fetchMock);
    expect(body.include_domains).toEqual(['a.test']);
    expect(body).not.toHaveProperty('exclude_domains');
    expect(body.contents).toBe('highlights');
    expect(body.start_published_date).toBe('2026-01-01');
    expect(body).not.toHaveProperty('read_results');
  });

  it('sends exclude_domains only when no include list is given, and keeps text for exa', async () => {
    const fetchMock = stubFetch(() => json({ id: 's', model: 'x', data: [] }));
    await webSearch({ query: 'q', model: 'exa/search', excludeDomains: ['b.test'], contents: 'text' });
    const body = bodyOf(fetchMock);
    expect(body.exclude_domains).toEqual(['b.test']);
    expect(body.contents).toBe('text');
  });

  it('posts a URL to /extract and returns the parsed page', async () => {
    const fetchMock = stubFetch(() => json({ url: 'https://example.com/a', final_url: 'https://example.com/a', title: 'A', content: '# A', truncated: false }));
    const page = await extractUrl('https://example.com/a');
    expect(urlOf(fetchMock)).toBe(`${BASE}/extract`);
    expect(bodyOf(fetchMock)).toEqual({ url: 'https://example.com/a' });
    expect(page).toMatchObject({ title: 'A', content: '# A' });
  });

  it('defaults research depth to quick and clamps max_sources', async () => {
    const fetchMock = stubFetch(() => json({ id: 'r', query: 'q', depth: 'quick', report: 'r', sources: [] }));
    await deepResearch({ query: 'q', maxSources: 500 });
    expect(urlOf(fetchMock)).toBe(`${BASE}/research`);
    expect(bodyOf(fetchMock)).toEqual({ query: 'q', depth: 'quick', max_sources: 60 });
  });

  it('sends a bounded rerank request and returns results unchanged', async () => {
    const fetchMock = stubFetch(() => json({ results: [{ index: 2, relevance_score: 0.9 }] }));
    const results = await rerank({ query: 'q', documents: ['d'.repeat(40_000)], topN: 50 });
    expect(results).toEqual([{ index: 2, relevance_score: 0.9 }]);
    const body = bodyOf(fetchMock);
    expect(body.model).toBe('nvidia/nvidia/nemotron-3.5-rerank-1b');
    expect(body.truncate).toBe('END');
    expect(body.documents[0]).toHaveLength(30_000);
    expect(body.top_n).toBe(1);
  });

  it('caps rerank documents at 100 items and at the 250,000-character budget', async () => {
    const fetchMock = stubFetch(() => json({ results: [] }));
    await rerank({ query: 'q', documents: Array.from({ length: 150 }, (_, i) => `doc ${i}`) });
    expect(bodyOf(fetchMock).documents).toHaveLength(100);

    await rerank({ query: 'q', documents: Array.from({ length: 10 }, () => 'x'.repeat(30_000)) });
    // 8 * 30,000 + query stays under 250,000; a ninth would exceed it.
    expect(bodyOf(fetchMock, 1).documents).toHaveLength(8);
  });

  it('returns no rerank results without a request when there are no documents', async () => {
    const fetchMock = stubFetch(() => json({}));
    expect(await rerank({ query: 'q', documents: [] })).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sorts embeddings by index, sends input_type only for non-Google models', async () => {
    const fetchMock = stubFetch(() =>
      json({
        data: [
          { index: 1, embedding: [2] },
          { index: 0, embedding: [1] },
        ],
      }),
    );
    expect(await embed({ input: ['a', 'b'] })).toEqual([[1], [2]]);
    expect(bodyOf(fetchMock)).toEqual({ model: 'google/gemini-embedding-001', input: ['a', 'b'] });

    await embed({ input: ['a'], model: 'nvidia/embed', inputType: 'query', dimensions: 256 });
    expect(bodyOf(fetchMock, 1)).toEqual({ model: 'nvidia/embed', input: ['a'], dimensions: 256, input_type: 'query' });
  });

  it('caps embedding inputs at 64 items', async () => {
    const fetchMock = stubFetch(() => json({ data: [] }));
    await embed({ input: Array.from({ length: 80 }, (_, i) => `t${i}`) });
    expect(bodyOf(fetchMock).input).toHaveLength(64);
  });

  it('rejects an OCR file one byte over the 4 MiB budget before any request', async () => {
    const fetchMock = stubFetch(() => json({}));
    const oversize = new Uint8Array(4 * 1024 * 1024 - 64 * 1024 + 1);
    await expect(ocrDocument({ bytes: oversize, filename: 'a.pdf', mime: 'application/pdf' })).rejects.toMatchObject({ status: 413 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uploads OCR as multipart form data without a Content-Type header', async () => {
    const fetchMock = stubFetch(() => json({ page_count: 1, markdown: 'x', pages: [], failed_pages: [] }));
    const res = await ocrDocument({ bytes: new Uint8Array([1, 2, 3]), filename: 'scan.png', mime: 'image/png' });
    expect(res.markdown).toBe('x');
    expect(urlOf(fetchMock)).toBe(`${BASE}/documents/ocr`);
    const form = initOf(fetchMock).body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('model')).toBe('chandra/ocr');
    expect(form.get('file')).toBeInstanceOf(Blob);
    expect((form.get('file') as Blob).type).toBe('image/png');
    expect((initOf(fetchMock).headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });

  it('caps vision images at 8, sets max_tokens to at least 1024 and reads the resolved model header', async () => {
    const fetchMock = stubFetch(() => json({ choices: [{ message: { content: 'ok' } }] }, 200, { 'x-freerouter-resolved-model': 'fr-vision-2' }));
    const images = Array.from({ length: 10 }, (_, i) => ({ url: `https://example.com/${i}.png` }));
    const res = await analyzeImages({ prompt: 'p', images, maxTokens: 100 });
    expect(res).toEqual({ text: 'ok', model: 'fr-vision-2' });
    expect(urlOf(fetchMock)).toBe(`${BASE}/chat/completions`);
    const body = bodyOf(fetchMock);
    expect(body.max_tokens).toBe(1024);
    expect(body.messages[0].content).toHaveLength(9);
  });

  it('falls back to the requested model name when the resolved-model header is absent', async () => {
    stubFetch(() => json({ choices: [{ message: { content: 'ok' } }] }));
    expect(await analyzeImages({ prompt: 'p', images: [{ url: 'https://example.com/a.png' }], maxTokens: 4096 })).toEqual({ text: 'ok', model: 'fr-vision' });
  });

  it('generates with the default model, steps 4 and no size', async () => {
    const fetchMock = stubFetch(() => json({ data: [{ b64_json: 'AAAA' }] }));
    const out = await generateImage({ prompt: 'a'.repeat(3000), size: '1024x768' });
    expect(out).toEqual({ b64: 'AAAA', model: 'cloudflare/flux-1-schnell' });
    expect(bodyOf(fetchMock)).toEqual({ model: 'cloudflare/flux-1-schnell', prompt: 'a'.repeat(2048), steps: 4 });
  });

  it('sends a valid size only for FLUX.2 models', async () => {
    const fetchMock = stubFetch(() => json({ data: [{ b64_json: 'AAAA' }] }));
    await generateImage({ prompt: 'p', model: IMAGE_MODELS[2], size: '1024x768' });
    expect(bodyOf(fetchMock)).toEqual({ model: 'cloudflare/flux-2-dev', prompt: 'p', size: '1024x768' });
    await generateImage({ prompt: 'p', model: IMAGE_MODELS[1], size: '1024' });
    expect(bodyOf(fetchMock, 1)).toEqual({ model: 'cloudflare/flux-2-klein-9b', prompt: 'p' });
  });

  it('fails when the image response has no base64 payload', async () => {
    stubFetch(() => json({ data: [{}] }));
    await expect(generateImage({ prompt: 'p' })).rejects.toThrow('Image generation returned no image.');
  });

  it('posts decisions with the default decider and maps question names', async () => {
    const fetchMock = stubFetch(() => json({ answers: [{ type: 'predicate', name: 'q1', probability: 0.5 }] }));
    const answers = await decide({ evidence: 'e'.repeat(40_000), questions: [{ instructions: 'Is it true?', name: 'q1' }] });
    expect(answers).toEqual([{ type: 'predicate', name: 'q1', probability: 0.5 }]);
    const body = bodyOf(fetchMock);
    expect(body.model).toBe('fr-decider');
    expect(body.input).toHaveLength(32_000);
    expect(body.questions).toEqual([{ type: 'predicate', instructions: 'Is it true?', name: 'q1' }]);
  });

  it('translates in order, capping input at 8 items of 500 characters', async () => {
    const fetchMock = stubFetch(() =>
      json({
        data: [
          { index: 1, text: 'two' },
          { index: 0, text: 'one' },
        ],
      }),
    );
    expect(await translate({ input: ['x'.repeat(900), 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], source: 'en', target: 'fr' })).toEqual(['one', 'two']);
    const body = bodyOf(fetchMock);
    expect(body.input).toHaveLength(8);
    expect(body.input[0]).toHaveLength(500);
  });

  it('lists models with an encoded type filter, or without one', async () => {
    const fetchMock = stubFetch(() => json({ data: [{ id: 'a' }, { id: 'b' }] }));
    expect(await listModels('chat model')).toEqual(['a', 'b']);
    expect(urlOf(fetchMock)).toBe(`${BASE}/models?type=chat%20model`);
    expect(initOf(fetchMock).method).toBe('GET');
    expect(initOf(fetchMock).body).toBeUndefined();
    await listModels();
    expect(urlOf(fetchMock, 1)).toBe(`${BASE}/models`);
  });
});

/* ------------------------------------------------------------------ search fallback */

describe('webSearch provider fallback', () => {
  it('moves to the next provider on 404 and returns the first success', async () => {
    const fetchMock = stubFetch((_url, init) =>
      JSON.parse(String(init.body)).model === 'tavily/search' ? json({ id: 'ok', model: 'tavily/search', data: [] }) : new Response('nope', { status: 404 }),
    );
    const res = await webSearch({ query: 'q' });
    expect(res.id).toBe('ok');
    expect(fetchMock.mock.calls.map((c) => JSON.parse(String(c[1]!.body)).model)).toEqual(['exa/search', 'tavily/search']);
  });

  it('throws the last error when every provider returns 404', async () => {
    const fetchMock = stubFetch(() => new Response('nope', { status: 404 }));
    await expect(webSearch({ query: 'q' })).rejects.toMatchObject({ status: 404 });
    expect(fetchMock.mock.calls.map((c) => JSON.parse(String(c[1]!.body)).model)).toEqual(['exa/search', 'tavily/search', 'firecrawl/search']);
  });

  it('does not fall back on a 500', async () => {
    const fetchMock = stubFetch(() => new Response('boom', { status: 500 }));
    await expect(webSearch({ query: 'q' })).rejects.toMatchObject({ status: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not fall back when a provider is pinned', async () => {
    const fetchMock = stubFetch(() => new Response('gone', { status: 404 }));
    await expect(webSearch({ query: 'q', model: 'exa/search' })).rejects.toMatchObject({ status: 404 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

/* ------------------------------------------------------------------ HTTP errors and key rotation */

describe('HTTP errors and key rotation', () => {
  it('maps a 401 to an error carrying the status and body, and marks the single key invalid', async () => {
    const fetchMock = stubFetch(() => new Response('invalid key', { status: 401 }));
    await expect(extractUrl('https://example.com')).rejects.toMatchObject({ status: 401, message: expect.stringContaining('invalid key') });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The slot is invalid for 30 minutes, so the next call fails without touching the network.
    await expect(extractUrl('https://example.com')).rejects.toMatchObject({ status: 401, message: expect.stringContaining('invalid') });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rotates a 401 to the next key and succeeds', async () => {
    setFreeRouterKeys('test-key', 'test-key-2');
    const fetchMock = stubFetch((_url, init) =>
      (init.headers as Record<string, string>).Authorization === 'Bearer test-key'
        ? new Response('invalid', { status: 401 })
        : json({ url: 'u', final_url: 'u', title: null, content: 'ok', truncated: false }),
    );
    const page = await extractUrl('https://example.com');
    expect(page.content).toBe('ok');
    expect(authOf(fetchMock, 0)).toBe('Bearer test-key');
    expect(authOf(fetchMock, 1)).toBe('Bearer test-key-2');
  });

  it('rotates a 429 to the next key', async () => {
    setFreeRouterKeys('test-key', 'test-key-2');
    const fetchMock = stubFetch((_url, init) =>
      (init.headers as Record<string, string>).Authorization === 'Bearer test-key'
        ? new Response('slow down', { status: 429, headers: { 'retry-after': '7' } })
        : json({ url: 'u', final_url: 'u', title: null, content: 'ok', truncated: false }),
    );
    expect((await extractUrl('https://example.com')).content).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('surfaces a 429 with the Retry-After delay for the retry layer', async () => {
    stubFetch(() => new Response('slow down', { status: 429, headers: { 'retry-after': '7' } }));
    await expect(extractUrl('https://example.com')).rejects.toMatchObject({ status: 429, retryAfterMs: 7000 });
  });

  it('rotates a 500 to the next key', async () => {
    setFreeRouterKeys('test-key', 'test-key-2');
    stubFetch((_url, init) =>
      (init.headers as Record<string, string>).Authorization === 'Bearer test-key'
        ? new Response('boom', { status: 500 })
        : json({ id: 'x', model: 'm', data: [] }),
    );
    expect((await webSearch({ query: 'q', model: 'exa/search' })).id).toBe('x');
  });

  it('does not rotate a 400, which would fail the same way on every key', async () => {
    setFreeRouterKeys('test-key', 'test-key-2');
    const fetchMock = stubFetch(() => new Response('bad input', { status: 400 }));
    await expect(extractUrl('https://example.com')).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws the last error after every key fails with a 500', async () => {
    setFreeRouterKeys('test-key', 'test-key-2');
    const fetchMock = stubFetch(() => new Response('boom', { status: 500 }));
    await expect(extractUrl('https://example.com')).rejects.toMatchObject({ status: 500, message: expect.stringContaining('boom') });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('turns a stalled request into a 504 once its own deadline passes', async () => {
    stubFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    await expect(extractUrl('https://example.com', { timeoutMs: 20 })).rejects.toMatchObject({
      status: 504,
      message: 'FreeRouter /extract timed out',
    });
  });

  it('rethrows a caller abort as AbortError and does not rotate keys', async () => {
    setFreeRouterKeys('test-key', 'test-key-2');
    const controller = new AbortController();
    let started!: () => void;
    const startedP = new Promise<void>((resolve) => {
      started = resolve;
    });
    const fetchMock = stubFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          started();
          init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    );
    const pending = extractUrl('https://example.com', { signal: controller.signal });
    await startedP;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('makes no request when the caller signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = stubFetch(() => json({}));
    await expect(extractUrl('https://example.com', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a 200 response with a non-JSON body as a SyntaxError', async () => {
    stubFetch(() => new Response('<html>gateway</html>', { status: 200 }));
    await expect(extractUrl('https://example.com')).rejects.toBeInstanceOf(SyntaxError);
  });

  it('rejects an empty 200 body as a SyntaxError', async () => {
    stubFetch(() => new Response('', { status: 200 }));
    await expect(webSearch({ query: 'q', model: 'exa/search' })).rejects.toBeInstanceOf(SyntaxError);
  });

  // Deliberate: a 200 with an unparseable body is usually a gateway fault, so the next key gets a try before
  // the SyntaxError surfaces. Costs at most one request per configured key.
  it('tries every key when a 200 body is malformed, then surfaces the parse error', async () => {
    setFreeRouterKeys('test-key', 'test-key-2');
    const fetchMock = stubFetch(() => new Response('not json', { status: 200 }));
    await expect(extractUrl('https://example.com')).rejects.toBeInstanceOf(SyntaxError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

/* ------------------------------------------------------------------ vision fallback to NVIDIA NIM */

describe('analyzeImages fallback to NVIDIA NIM', () => {
  it('falls back to the NIM vision model when FreeRouter is unavailable', async () => {
    process.env.NVIDIA_NIM_API_KEY = 'test-nim-key';
    process.env.NVIDIA_NIM_BASE_URL = `${NIM_BASE}/`;
    resetKeyPools();
    const fetchMock = stubFetch((url) =>
      url.startsWith(BASE)
        ? new Response('upstream_unavailable', { status: 503 })
        : json({ choices: [{ message: { content: 'a chart' } }] }),
    );
    const res = await analyzeImages({ prompt: 'p', images: [{ url: 'https://example.com/a.png' }] });
    expect(res).toEqual({ text: 'a chart', model: 'nim:nvidia/nemotron-3.5-super-vl-120b-a12b' });
    expect(urlOf(fetchMock, 1)).toBe(`${NIM_BASE}/chat/completions`);
    expect(authOf(fetchMock, 1)).toBe('Bearer test-nim-key');
  });

  it('honours NVIDIA_NIM_VISION_MODEL for the fallback', async () => {
    process.env.NVIDIA_NIM_API_KEY = 'test-nim-key';
    process.env.NVIDIA_NIM_VISION_MODEL = 'custom/vision';
    resetKeyPools();
    const fetchMock = stubFetch((url) => (url.startsWith(BASE) ? new Response('', { status: 503 }) : json({ choices: [{ message: { content: 'x' } }] })));
    const res = await analyzeImages({ prompt: 'p', images: [] });
    expect(res.model).toBe('nim:custom/vision');
    expect(bodyOf(fetchMock, 1).model).toBe('custom/vision');
    expect(String(urlOf(fetchMock, 1))).toBe(`${NVIDIA_NIM_DEFAULT_BASE_URL}/chat/completions`);
  });

  it('fails with 503 when vision is down and no NIM key exists', async () => {
    stubFetch(() => new Response('', { status: 503 }));
    await expect(analyzeImages({ prompt: 'p', images: [] })).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining('no NVIDIA NIM key'),
    });
  });

  it('rethrows a 400 from the vision route without falling back', async () => {
    process.env.NVIDIA_NIM_API_KEY = 'test-nim-key';
    resetKeyPools();
    const fetchMock = stubFetch(() => new Response('bad request', { status: 400 }));
    await expect(analyzeImages({ prompt: 'p', images: [] })).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
