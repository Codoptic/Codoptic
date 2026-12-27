/**
 * Typed client for FreeRouter's non-chat services. Every call leases a key from the
 * shared `freerouter` pool (rotation, per-key concurrency cap, 401/429 health) and has
 * its own deadline. Contracts follow FreeRouter's docs/API_CONTRACTS.md.
 *
 * Service map (live-probed 17 Dec 2026):
 *   search      POST /search            exa/search | tavily/search | firecrawl/search
 *   extract     POST /extract           jina/reader (URL → Markdown)
 *   research    POST /research          multi-round cited report
 *   rerank      POST /rerank            nvidia/nvidia/nemotron-3.5-rerank-{1b,8b}
 *   embeddings  POST /embeddings        google/gemini-embedding-001, nvidia nemotron embed
 *   ocr         POST /documents/ocr     chandra/ocr (PDF/PNG/JPEG → Markdown)
 *   decisions   POST /decisions         fr-decider | jev/jev-latest | perplexity deciders
 *   vision      POST /chat/completions  fr-vision (image_url parts)
 *   images      POST /images/generations cloudflare/flux-*
 *   speech      POST /audio/transcriptions fish/transcribe-2-pro | elevenlabs/scribe_v2 (see transcribe.ts)
 *   translate   POST /translations      mymemory/translate
 */
import { codopticEnv, getKeyPool, withKeyRotation } from '@/lib/agent/providers/keyPool';
import { makeRetryError } from '@/lib/agent/providers/retry';
import { FREE_ROUTER_DEFAULT_BASE_URL } from '@/lib/agent/providers/freerouter';
import { NVIDIA_NIM_DEFAULT_BASE_URL } from '@/lib/agent/providers/nvidia';
import { recordServiceUse } from '@/lib/analytics/record';
import type { UsageKind } from '@/lib/analytics/types';

export interface FreeRouterCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** What the call is for, in the usage record. Set by the caller when the path alone does not say (a picture sent to chat). */
  usageKind?: UsageKind;
}

/** Search, research and speech are named by their path; anything else is counted as "other" unless the caller says what it was. */
function usageKindOf(path: string, given?: UsageKind): UsageKind {
  if (given) return given;
  if (path.startsWith('/search')) return 'search';
  if (path.startsWith('/research')) return 'research';
  if (path.startsWith('/audio/')) return 'voice';
  return 'other';
}

export function freeRouterBaseUrl(): string {
  return (codopticEnv().FREE_ROUTER_BASE_URL?.trim() || FREE_ROUTER_DEFAULT_BASE_URL).replace(/\/+$/, '');
}

export function freeRouterConfigured(): boolean {
  return getKeyPool('freerouter').size > 0;
}

async function call<T>(
  path: string,
  init: { method?: 'GET' | 'POST'; json?: unknown; form?: FormData },
  opts: FreeRouterCallOptions & { defaultTimeoutMs: number },
): Promise<{ data: T; resolvedModel: string | null }> {
  const pool = getKeyPool('freerouter');
  if (!pool.size) {
    throw Object.assign(new Error('FreeRouter is not configured. Set FREE_ROUTER_API_KEY (or FREE_ROUTER_API_KEY_1..N).'), { status: 401 });
  }
  const started = Date.now();
  const result = await withKeyRotation(
    pool,
    async (key) => {
      const timeout = AbortSignal.timeout(opts.timeoutMs ?? opts.defaultTimeoutMs);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await fetch(`${freeRouterBaseUrl()}${path}`, {
          method: init.method ?? 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
          signal,
        });
      } catch (err) {
        if (timeout.aborted && !opts.signal?.aborted) throw Object.assign(new Error(`FreeRouter ${path} timed out`), { status: 504 });
        throw err;
      }
      if (!res.ok) throw await makeRetryError(res);
      return { data: (await res.json()) as T, resolvedModel: res.headers.get('x-freerouter-resolved-model') };
    },
    { signal: opts.signal },
  );
  // Counted once, when the service answered. A failed try (which the key rotation may repeat) is not a use.
  const model = typeof (init.json as { model?: unknown } | undefined)?.model === 'string' ? String((init.json as { model: string }).model) : (result.resolvedModel ?? path);
  recordServiceUse({
    kind: usageKindOf(path, opts.usageKind),
    provider: 'freerouter',
    model,
    usage: (result.data as { usage?: Record<string, unknown> } | null)?.usage,
    ms: Date.now() - started,
  });
  return result;
}

/* ------------------------------------------------------------------ search / extract / research */

export type SearchModel = 'exa/search' | 'tavily/search' | 'firecrawl/search';

export interface SearchRequest {
  query: string;
  model?: SearchModel;
  numResults?: number;
  includeDomains?: string[];
  excludeDomains?: string[];
  startPublishedDate?: string;
  contents?: 'highlights' | 'text' | 'none';
  /** Read the top N result pages to Markdown (0–5). */
  readResults?: number;
  readMaxChars?: number;
}

export interface SearchResult {
  index: number;
  title: string | null;
  url: string;
  published_date: string | null;
  highlights?: string[] | string | null;
  text?: string | null;
  page?: { final_url: string; title: string | null; content: string; truncated: boolean; source: string; warning?: string };
  page_error?: { code: string; message: string };
}

export interface SearchResponse {
  id: string;
  model: string;
  data: SearchResult[];
  usage?: Record<string, unknown>;
}

export async function webSearch(req: SearchRequest, opts: FreeRouterCallOptions = {}): Promise<SearchResponse> {
  const body: Record<string, unknown> = { query: req.query.slice(0, 2000) };
  if (req.model) body.model = req.model;
  if (req.numResults) body.num_results = clamp(req.numResults, 1, 10);
  if (req.includeDomains?.length) body.include_domains = req.includeDomains.slice(0, 20);
  else if (req.excludeDomains?.length) body.exclude_domains = req.excludeDomains.slice(0, 20);
  if (req.startPublishedDate) body.start_published_date = req.startPublishedDate;
  if (req.contents) body.contents = req.model === 'firecrawl/search' && req.contents === 'text' ? 'highlights' : req.contents;
  if (req.readResults) {
    body.read_results = clamp(req.readResults, 0, 5);
    body.read_max_chars = clamp(req.readMaxChars ?? 8000, 1000, 50_000);
  }
  const models: SearchModel[] = req.model ? [req.model] : ['exa/search', 'tavily/search', 'firecrawl/search'];
  let lastError: unknown;
  // Search providers have separate monthly credit; try the next provider when one is spent.
  for (const model of models) {
    try {
      const { data } = await call<SearchResponse>('/search', { json: { ...body, model } }, { ...opts, defaultTimeoutMs: req.readResults ? 120_000 : 60_000 });
      return data;
    } catch (err) {
      lastError = err;
      const status = (err as { status?: number }).status;
      if (status !== 429 && status !== 503 && status !== 404) throw err;
    }
  }
  throw lastError;
}

export interface ExtractResponse {
  url: string;
  final_url: string;
  title: string | null;
  description?: string | null;
  content: string;
  truncated: boolean;
  published_time?: string;
  warning?: string;
}

export async function extractUrl(url: string, opts: FreeRouterCallOptions = {}): Promise<ExtractResponse> {
  const { data } = await call<ExtractResponse>('/extract', { json: { url } }, { ...opts, defaultTimeoutMs: 60_000 });
  return data;
}

export interface ResearchResponse {
  id: string;
  query: string;
  depth: string;
  report: string;
  stop_reason?: string;
  sources: Array<{ id: number; url: string; title: string | null; status?: string; read_source?: string | null; read_error?: string | null }>;
  coverage?: Array<{ id?: number | string; status?: string; note?: string }>;
  degraded?: Array<{ code: string; detail?: string }>;
  usage?: Record<string, unknown>;
}

export async function deepResearch(
  req: { query: string; depth?: 'quick' | 'standard' | 'deep'; maxSources?: number },
  opts: FreeRouterCallOptions = {},
): Promise<ResearchResponse> {
  const body: Record<string, unknown> = { query: req.query.slice(0, 2000), depth: req.depth ?? 'quick' };
  if (req.maxSources) body.max_sources = clamp(req.maxSources, 1, 60);
  const { data } = await call<ResearchResponse>('/research', { json: body }, { ...opts, defaultTimeoutMs: 300_000 });
  return data;
}

export interface ResearchStreamEvent {
  /** The SSE event name, e.g. plan, search, read, verify, draft. */
  event: string;
  data: unknown;
}

/** Parses a text/event-stream body into events. Blocks without JSON data are kept with their raw text. */
export function parseEventStream(text: string): ResearchStreamEvent[] {
  const events: ResearchStreamEvent[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (!data.length) continue;
    const raw = data.join('\n');
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      /* keep the text */
    }
    events.push({ event, data: parsed });
  }
  return events;
}

/**
 * Runs deep research as a stream and reports each step to `onEvent`. The final object is the same as the
 * non-streamed answer. A `failure` event becomes an error with its code, which the caller reports as it is.
 */
export async function deepResearchStream(
  req: { query: string; depth?: 'quick' | 'standard' | 'deep' },
  onEvent: (event: ResearchStreamEvent) => void | Promise<void>,
  opts: FreeRouterCallOptions = {},
): Promise<ResearchResponse> {
  const pool = getKeyPool('freerouter');
  if (!pool.size) throw Object.assign(new Error('FreeRouter is not configured.'), { status: 401 });
  const body = JSON.stringify({ query: req.query.slice(0, 2000), depth: req.depth ?? 'quick', stream: true });
  const outcome = await withKeyRotation(
    pool,
    async (key) => {
      const timeout = AbortSignal.timeout(opts.timeoutMs ?? 300_000);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      const res = await fetch(`${freeRouterBaseUrl()}/research`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body,
        signal,
      });
      if (!res.ok) throw await makeRetryError(res);
      if (!res.body) throw Object.assign(new Error('FreeRouter research returned no stream.'), { status: 502 });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      // Assigned inside the handler below, so the type is declared, not inferred from null.
      const outcome = { result: null as ResearchResponse | null, failure: null as { code?: string; message?: string } | null };
      const handle = async (block: string) => {
        for (const ev of parseEventStream(`${block}\n\n`)) {
          if (ev.event === 'result') outcome.result = ev.data as ResearchResponse;
          else if (ev.event === 'failure') outcome.failure = (ev.data ?? {}) as { code?: string; message?: string };
          else await onEvent(ev);
        }
      };
      try {
        for (;;) {
          const { done, value } = await reader.read();
          buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? '';
          for (const block of blocks) await handle(block);
          if (done) break;
        }
        if (buffer.trim()) await handle(buffer);
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      // Returned, not thrown, so key rotation never retries a research run that already failed on the service.
      return outcome;
    },
    { signal: opts.signal },
  );
  if (outcome.failure) throw Object.assign(new Error(`${outcome.failure.code ?? 'research_failed'}: ${outcome.failure.message ?? 'Research failed.'}`), { code: outcome.failure.code });
  if (!outcome.result) throw new Error('FreeRouter research ended without a report.');
  recordServiceUse({ kind: 'research', provider: 'freerouter', model: 'research', usage: outcome.result.usage });
  return outcome.result;
}

/* ------------------------------------------------------------------ retrieval */

export const RERANK_MODELS = ['nvidia/nvidia/nemotron-3.5-rerank-1b', 'nvidia/nvidia/nemotron-3.5-rerank-8b'] as const;

export interface RerankResult {
  index: number;
  relevance_score: number;
}

export async function rerank(
  req: { query: string; documents: string[]; topN?: number; model?: (typeof RERANK_MODELS)[number] },
  opts: FreeRouterCallOptions = {},
): Promise<RerankResult[]> {
  if (!req.documents.length) return [];
  // FreeRouter rejects blank passages (400), and indices must stay aligned with the caller's list.
  const documents = req.documents.slice(0, 100).map((d) => (d.trim() ? d.slice(0, 30_000) : '(empty)'));
  // Keep the combined body under FreeRouter's 256,000-character rerank limit.
  let total = req.query.length;
  const bounded: string[] = [];
  for (const doc of documents) {
    if (total + doc.length > 250_000) break;
    total += doc.length;
    bounded.push(doc);
  }
  const { data } = await call<{ results: RerankResult[] }>(
    '/rerank',
    {
      json: {
        model: req.model ?? RERANK_MODELS[0],
        query: req.query.slice(0, 8192),
        documents: bounded,
        top_n: req.topN ? clamp(req.topN, 1, bounded.length) : undefined,
        truncate: 'END',
      },
    },
    { ...opts, defaultTimeoutMs: 60_000 },
  );
  return data.results;
}

export async function embed(
  req: { input: string[]; model?: string; dimensions?: number; inputType?: 'query' | 'passage' },
  opts: FreeRouterCallOptions = {},
): Promise<number[][]> {
  const model = req.model ?? 'google/gemini-embedding-001';
  const body: Record<string, unknown> = { model, input: req.input.slice(0, 64) };
  if (req.dimensions) body.dimensions = req.dimensions;
  if (req.inputType && !model.startsWith('google/')) body.input_type = req.inputType;
  const { data } = await call<{ data: Array<{ index: number; embedding: number[] }> }>('/embeddings', { json: body }, { ...opts, defaultTimeoutMs: 60_000 });
  return data.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

/* ------------------------------------------------------------------ documents / vision / images */

export interface OcrResponse {
  page_count: number;
  markdown: string;
  pages: Array<{ page: number; markdown: string }>;
  failed_pages: Array<{ page: number; reason: string }>;
}

export async function ocrDocument(
  file: { bytes: Uint8Array; filename: string; mime: 'application/pdf' | 'image/png' | 'image/jpeg' },
  opts: FreeRouterCallOptions = {},
): Promise<OcrResponse> {
  if (file.bytes.byteLength > 4 * 1024 * 1024 - 64 * 1024) {
    throw Object.assign(new Error('OCR input must be under 4 MiB (FreeRouter request limit); split the PDF first.'), { status: 413 });
  }
  return (
    await call<OcrResponse>(
      '/documents/ocr',
      {
        form: (() => {
          const form = new FormData();
          form.append('model', 'chandra/ocr');
          form.append('file', new Blob([file.bytes as BlobPart], { type: file.mime }), file.filename);
          return form;
        })(),
      },
      { ...opts, defaultTimeoutMs: 180_000 },
    )
  ).data;
}

export interface VisionImage {
  /** data: URL or https URL. */
  url: string;
}

/**
 * Describe or analyse images with FreeRouter's `fr-vision` alias. Falls back to the
 * direct NVIDIA NIM vision model when the gateway has no healthy vision upstream
 * (it returns 503 `upstream_unavailable` at times).
 */
export async function analyzeImages(
  req: { prompt: string; images: VisionImage[]; maxTokens?: number; model?: string },
  opts: FreeRouterCallOptions = {},
): Promise<{ text: string; model: string }> {
  const content = [{ type: 'text', text: req.prompt }, ...req.images.slice(0, 8).map((img) => ({ type: 'image_url', image_url: { url: img.url } }))];
  const body = {
    model: req.model ?? 'fr-vision',
    messages: [{ role: 'user', content }],
    // Vision upstreams reason before answering; a small cap returns an empty message.
    max_tokens: Math.max(req.maxTokens ?? 2048, 1024),
  };
  type ChatJson = { choices?: Array<{ message?: { content?: string | null } }> };
  try {
    const { data, resolvedModel } = await call<ChatJson>('/chat/completions', { json: body }, { ...opts, usageKind: 'picture', defaultTimeoutMs: 120_000 });
    const text = data.choices?.[0]?.message?.content ?? '';
    if (text.trim()) return { text, model: resolvedModel ?? body.model };
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 400 || status === 413) throw err;
  }
  return analyzeImagesWithNim({ ...body, model: codopticEnv().NVIDIA_NIM_VISION_MODEL?.trim() || 'nvidia/nemotron-3.5-super-vl-120b-a12b' }, opts);
}

async function analyzeImagesWithNim(body: Record<string, unknown>, opts: FreeRouterCallOptions): Promise<{ text: string; model: string }> {
  const pool = getKeyPool('nvidia');
  if (!pool.size) throw Object.assign(new Error('Vision is unavailable on FreeRouter and no NVIDIA NIM key is configured.'), { status: 503 });
  const base = (codopticEnv().NVIDIA_NIM_BASE_URL?.trim() || NVIDIA_NIM_DEFAULT_BASE_URL).replace(/\/+$/, '');
  return withKeyRotation(
    pool,
    async (key) => {
      const timeout = AbortSignal.timeout(opts.timeoutMs ?? 120_000);
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      });
      if (!res.ok) throw await makeRetryError(res);
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string | null } }> };
      return { text: json.choices?.[0]?.message?.content ?? '', model: `nim:${String(body.model)}` };
    },
    { signal: opts.signal },
  );
}

export async function transcribeWithGateway(model: 'fish/transcribe-2-pro' | 'elevenlabs/scribe_v2', audio: Blob, filename: string, opts: FreeRouterCallOptions = {}): Promise<string> {
  const form = new FormData();
  form.append('model', model);
  form.append('file', audio, filename);
  const { data } = await call<{ text?: string }>('/audio/transcriptions', { form }, { ...opts, defaultTimeoutMs: 60_000 });
  return data.text ?? '';
}

export const IMAGE_MODELS = ['cloudflare/flux-1-schnell', 'cloudflare/flux-2-klein-9b', 'cloudflare/flux-2-dev'] as const;

export async function generateImage(
  req: { prompt: string; model?: (typeof IMAGE_MODELS)[number]; size?: string },
  opts: FreeRouterCallOptions = {},
): Promise<{ b64: string; model: string }> {
  const model = req.model ?? 'cloudflare/flux-1-schnell';
  const body: Record<string, unknown> = { model, prompt: req.prompt.slice(0, 2048) };
  if (model === 'cloudflare/flux-1-schnell') body.steps = 4;
  else if (req.size && /^\d{3,4}x\d{3,4}$/.test(req.size)) body.size = req.size;
  const { data } = await call<{ data: Array<{ b64_json: string }> }>('/images/generations', { json: body }, { ...opts, defaultTimeoutMs: 120_000 });
  const b64 = data.data?.[0]?.b64_json;
  if (!b64) throw new Error('Image generation returned no image.');
  return { b64, model };
}

/* ------------------------------------------------------------------ decisions / translation */

export interface DecisionAnswer {
  type: string;
  name: string | null;
  probability?: number;
  choice?: unknown;
  score?: number;
  probabilities?: Record<string, number>;
}

/**
 * Calibrated yes/no judgement (OpenAI Decisions shape). `fr-decider` runs on chat models
 * with strict JSON schema and does not spend the Jev allowance.
 */
export async function decide(
  req: { evidence: string; questions: Array<{ instructions: string; name?: string }>; model?: string },
  opts: FreeRouterCallOptions = {},
): Promise<DecisionAnswer[]> {
  const { data } = await call<{ answers: DecisionAnswer[] }>(
    '/decisions',
    {
      json: {
        model: req.model ?? 'fr-decider',
        input: req.evidence.slice(0, 32_000),
        questions: req.questions.slice(0, 40).map((q) => ({ type: 'predicate', instructions: q.instructions, ...(q.name ? { name: q.name } : {}) })),
      },
    },
    { ...opts, defaultTimeoutMs: 90_000 },
  );
  return data.answers;
}

export async function translate(
  req: { input: string[]; source: string; target: string },
  opts: FreeRouterCallOptions = {},
): Promise<string[]> {
  const { data } = await call<{ data: Array<{ index: number; text: string }> }>(
    '/translations',
    { json: { input: req.input.slice(0, 8).map((t) => t.slice(0, 500)), source: req.source, target: req.target } },
    { ...opts, defaultTimeoutMs: 60_000 },
  );
  return data.data.sort((a, b) => a.index - b.index).map((d) => d.text);
}

export async function listModels(type?: string, opts: FreeRouterCallOptions = {}): Promise<string[]> {
  const { data } = await call<{ data: Array<{ id: string }> }>(`/models${type ? `?type=${encodeURIComponent(type)}` : ''}`, { method: 'GET' }, { ...opts, defaultTimeoutMs: 30_000 });
  return data.data.map((m) => m.id);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)));
}
