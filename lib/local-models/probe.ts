/**
 * Ask a local model server what it is and what it serves. Server side only: the browser cannot reach most of these
 * servers across origins, and the Ollama adapter needs the same answers.
 *
 * Every answer is read by its shape, never its status: LM Studio answers 200 with an error body on routes it lacks.
 */
import { checkOutboundModelTarget } from '@/lib/security/outboundUrl';
import { RUNTIMES, openAiBaseUrl, runtimeInfo, serverRoot, type DetectedRuntime, type LocalModel, type RuntimeId } from './runtimes';

const PROBE_TIMEOUT_MS = 2_000;
const MODEL_TIMEOUT_MS = 8_000;
/** The first question to an address: longer than the rest, as silence here ends the whole look. */
const REACH_TIMEOUT_MS = 4_000;
/** Far above any real model list; a server that sends more is not one. */
const MAX_REPLY_BYTES = 5_000_000;
/** `/api/show` is one request per model; a long library is described for this many and listed for the rest. */
const MAX_DESCRIBED_MODELS = 40;

type Json = Record<string, unknown>;

export interface ProbeOptions {
  apiKey?: string;
  signal?: AbortSignal;
}

/** The server answered and refused the key: it is there, so this is not "nothing listening". */
export class LocalAuthError extends Error {
  status = 401;
  constructor() {
    super('The server asks for an API key, or refused the one given.');
  }
}

async function readCapped(res: Response): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_REPLY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function getJson(
  url: string,
  opts: ProbeOptions & { body?: Json; timeoutMs?: number; onUnreachable?: () => void } = {},
): Promise<Json | null> {
  if (!(await checkOutboundModelTarget(url)).ok) return null;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? PROBE_TIMEOUT_MS);
  let answered = false;
  try {
    const res = await fetch(url, {
      method: opts.body ? 'POST' : 'GET',
      // A redirect could carry the Authorization header to a host the person never typed.
      redirect: 'error',
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      headers: {
        'Content-Type': 'application/json',
        ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
      },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
    });
    answered = true;
    if (res.status === 401 || res.status === 403) throw new LocalAuthError();
    if (!res.ok) return null;
    const json = await readCapped(res);
    return json && typeof json === 'object' ? (json as Json) : null;
  } catch (error) {
    if (error instanceof LocalAuthError) throw error;
    if (!answered) opts.onUnreachable?.();
    return null;
  }
}

const num = (value: unknown): number | undefined => (typeof value === 'number' && value > 0 ? value : undefined);
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const rows = (value: unknown): Json[] => (Array.isArray(value) ? value.filter((v): v is Json => !!v && typeof v === 'object') : []);
const obj = (value: unknown): Json => (value && typeof value === 'object' ? (value as Json) : {});

/** Whether the server at `baseUrl` is Ollama, which gets its own adapter. Cached: it is asked before every model call. */
const ollamaCache = new Map<string, { value: boolean; at: number }>();
const OLLAMA_CACHE_MS = 60_000;

export async function isOllama(baseUrl: string, opts: ProbeOptions = {}): Promise<boolean> {
  const root = serverRoot(openAiBaseUrl(baseUrl));
  const hit = ollamaCache.get(root);
  if (hit && Date.now() - hit.at < OLLAMA_CACHE_MS) return hit.value;
  // llama-server imitates parts of Ollama's API, so it is ruled out by its own route first.
  const props = await getJson(`${root}/props`, opts).catch(() => null);
  const version = props?.default_generation_settings ? null : await getJson(`${root}/api/version`, opts).catch(() => null);
  // Other servers answer /api/version too; only one that also lists models as Ollama does is treated as Ollama.
  const tags = typeof version?.version === 'string' ? await getJson(`${root}/api/tags`, opts).catch(() => null) : null;
  const value = Array.isArray(tags?.models);
  // Only a yes is kept: a server that was not up yet must be asked again.
  if (value) ollamaCache.set(root, { value, at: Date.now() });
  return value;
}

export function resetProbeCache(): void {
  ollamaCache.clear();
}

export async function describeOllamaModel(baseUrl: string, model: string, opts: ProbeOptions = {}): Promise<LocalModel | null> {
  const root = serverRoot(openAiBaseUrl(baseUrl));
  const show = await getJson(`${root}/api/show`, { ...opts, body: { model }, timeoutMs: MODEL_TIMEOUT_MS });
  if (!show || !show.model_info) return null;
  const capabilities = Array.isArray(show.capabilities) ? (show.capabilities as unknown[]).map(String) : null;
  const contextEntry = Object.entries(obj(show.model_info)).find(([key]) => key.endsWith('.context_length'));
  return {
    id: model,
    maxContext: num(contextEntry?.[1]),
    ...(capabilities
      ? { tools: capabilities.includes('tools'), vision: capabilities.includes('vision'), thinking: capabilities.includes('thinking') }
      : {}),
  };
}

async function ollamaModels(root: string, opts: ProbeOptions): Promise<LocalModel[] | null> {
  const tags = await getJson(`${root}/api/tags`, { ...opts, timeoutMs: MODEL_TIMEOUT_MS });
  if (!tags || !Array.isArray(tags.models)) return null;
  const running = await getJson(`${root}/api/ps`, opts);
  const loaded = new Map(rows(running?.models).map((row) => [String(row.name ?? row.model), num(row.context_length)]));
  return Promise.all(
    rows(tags.models).map(async (row, index): Promise<LocalModel> => {
      const id = String(row.name ?? row.model);
      const described = index < MAX_DESCRIBED_MODELS ? await describeOllamaModel(root, id, opts) : null;
      return {
        ...(described ?? { id }),
        sizeBytes: num(row.size),
        loaded: loaded.has(id),
        ...(loaded.get(id) ? { contextWindow: loaded.get(id) } : {}),
      };
    }),
  );
}

async function lmStudioModels(root: string, opts: ProbeOptions): Promise<LocalModel[] | null> {
  const v1 = await getJson(`${root}/api/v1/models`, { ...opts, timeoutMs: MODEL_TIMEOUT_MS });
  if (v1 && Array.isArray(v1.models) && rows(v1.models).some((row) => typeof row.key === 'string')) {
    return rows(v1.models)
      .filter((row) => row.type !== 'embedding')
      .map((row) => {
        const instance = rows(row.loaded_instances)[0];
        const capabilities = obj(row.capabilities);
        return {
          id: String(instance?.id ?? row.key),
          contextWindow: num(obj(instance?.config).context_length),
          maxContext: num(row.max_context_length),
          ...(typeof capabilities.trained_for_tool_use === 'boolean' ? { tools: capabilities.trained_for_tool_use } : {}),
          vision: capabilities.vision === true,
          sizeBytes: num(row.size_bytes),
          loaded: !!instance,
        };
      });
  }
  const v0 = await getJson(`${root}/api/v0/models`, { ...opts, timeoutMs: MODEL_TIMEOUT_MS });
  if (v0 && rows(v0.data).some((row) => typeof row.state === 'string')) {
    return rows(v0.data)
      .filter((row) => row.type !== 'embeddings')
      .map((row) => ({
        id: String(row.id),
        contextWindow: num(row.loaded_context_length),
        maxContext: num(row.max_context_length),
        ...(Array.isArray(row.capabilities) ? { tools: row.capabilities.includes('tool_use') } : {}),
        vision: row.type === 'vlm',
        loaded: row.state === 'loaded',
      }));
  }
  return null;
}

interface OpenAiListing {
  models: LocalModel[];
  owner?: string;
}

async function openAiModels(baseUrl: string, opts: ProbeOptions): Promise<OpenAiListing | null> {
  const list = await getJson(`${baseUrl}/models`, { ...opts, timeoutMs: MODEL_TIMEOUT_MS });
  if (!list || !Array.isArray(list.data)) return null;
  return {
    owner: str(rows(list.data)[0]?.owned_by),
    models: rows(list.data)
      .filter((row) => typeof row.id === 'string')
      .map((row) => ({
        id: String(row.id),
        contextWindow: num(row.max_model_len) ?? num(row.context_length) ?? num(obj(row.meta).n_ctx),
        maxContext: num(obj(row.meta).n_ctx_train),
      })),
  };
}

/** Which runtime a generic OpenAI-compatible server is likely to be, from what it says and the port it is on. */
function runtimeByHint(owner: string | undefined, baseUrl: string): RuntimeId {
  if (owner === 'vllm') return 'vllm';
  if (owner === 'sglang') return 'sglang';
  if (owner === 'llamacpp') return 'llamacpp';
  let port = '';
  try {
    port = new URL(baseUrl).port;
  } catch {
    return 'openai-compatible';
  }
  if (port === '1337') return 'jan';
  if (port === '1234') return 'lmstudio';
  return 'openai-compatible';
}

/**
 * The server at one address, or null when nothing there speaks a model API. Throws LocalAuthError when it is there but
 * wants a key.
 */
export async function inspectServer(rawBaseUrl: string, opts: ProbeOptions = {}): Promise<DetectedRuntime | null> {
  const baseUrl = openAiBaseUrl(rawBaseUrl);
  const root = serverRoot(baseUrl);
  const found = (runtime: RuntimeId, models: LocalModel[], version?: string): DetectedRuntime => ({
    runtime,
    label: runtimeInfo(runtime)?.label ?? 'OpenAI-compatible server',
    baseUrl,
    models,
    ...(version ? { version } : {}),
  });

  let silent = false;
  const props = await getJson(`${root}/props`, { ...opts, timeoutMs: REACH_TIMEOUT_MS, onUnreachable: () => (silent = true) });
  // Nothing answered at all: asking the other routes would only wait out each of their timeouts in turn (28 s, live).
  if (silent) return null;
  if (props?.default_generation_settings) {
    const context = num(obj(props.default_generation_settings).n_ctx);
    const vision = obj(props.modalities).vision === true;
    const caps = obj(props.chat_template_caps);
    const listed = (await openAiModels(baseUrl, opts))?.models ?? [];
    const models = listed.map((model) => ({
      ...model,
      ...(context ? { contextWindow: context } : {}),
      ...(typeof caps.supports_tools === 'boolean' ? { tools: caps.supports_tools } : {}),
      vision,
      loaded: true,
    }));
    return found('llamacpp', models, str(props.build_info));
  }

  const version = await getJson(`${root}/api/version`, opts);
  if (typeof version?.version === 'string') {
    const models = await ollamaModels(root, opts);
    if (models) return found('ollama', models, version.version);
  }

  const lmStudio = await lmStudioModels(root, opts);
  if (lmStudio) return found('lmstudio', lmStudio);

  const listing = await openAiModels(baseUrl, opts);
  if (!listing) return null;
  const runtime = runtimeByHint(listing.owner, baseUrl);
  const info = runtime === 'vllm' ? await getJson(`${root}/version`, opts) : null;
  return found(runtime, listing.models.map((model) => ({ ...model, loaded: true })), str(info?.version));
}

/** Every local server answering on a default port, plus the addresses given (the configured and the typed one). */
export async function detectServers(extra: string[] = [], opts: ProbeOptions = {}): Promise<DetectedRuntime[]> {
  const addresses = new Map<string, boolean>();
  for (const url of [...extra.filter(Boolean), ...RUNTIMES.map((runtime) => runtime.baseUrl)]) {
    const base = openAiBaseUrl(url);
    // localhost and 127.0.0.1 name the same server; list it once.
    const key = base.replace('//127.0.0.1', '//localhost');
    if (!addresses.has(key)) addresses.set(key, extra.includes(url));
  }
  const found = await Promise.all(
    Array.from(addresses, async ([url, isExtra]) => {
      try {
        // The key goes only to the addresses the person or the operator named, never to a guessed port.
        return await inspectServer(url, isExtra ? opts : { signal: opts.signal });
      } catch {
        return null;
      }
    }),
  );
  return found.filter((server): server is DetectedRuntime => server !== null);
}
