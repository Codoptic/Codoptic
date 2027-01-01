import { FreeRouterProvider } from '@/lib/agent/providers/freerouter';
import { makeProvider, PROVIDER_ENV, resolveProviderApiKey, resolveProviderEndpoint } from '@/lib/agent/providers';
import { PROVIDER_IDS } from '@/lib/agent/providers/schema';
import type { ProviderConfig, ProviderId } from '@/lib/agent/providers/types';
import { getProviderDefaultModel, PROVIDER_MODEL_ENV } from '@/lib/agent/utils/provider-models';
import { redactSecretText } from '@/lib/security/secrets';
import { withoutAddresses, type HealthResult } from './types';

/** How long one provider may take to answer a one-token request before it counts as slow. */
export const PROBE_TIMEOUT_MS = 20_000;
/** An answer slower than this is still a pass, but a warning, so the person knows the provider is struggling. */
export const SLOW_ANSWER_MS = 5_000;

export const PROVIDER_LABEL: Record<ProviderId, string> = {
  freerouter: 'FreeRouter',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  foundry: 'Azure AI Foundry',
  grok: 'xAI Grok',
  local: 'your local model',
  mistral: 'Mistral',
  deepseek: 'DeepSeek',
  nvidia: 'NVIDIA NIM',
  openrouter: 'OpenRouter',
};

export type ProviderProblem = 'bad_key' | 'no_quota' | 'unknown_model' | 'unreachable' | 'slow' | 'other';

const NETWORK_CODES = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

interface ErrorLike {
  name?: string;
  message?: string;
  status?: number;
  statusCode?: number;
  code?: string;
  cause?: { code?: string };
}

/**
 * Sorts a failed one-token request by what the error says, from its HTTP status and its network code. The model's
 * own reply text is never read here. A message is read only for a 400 or 422, to tell a bad model name from other bad requests.
 */
export function classifyProviderError(error: unknown): ProviderProblem {
  const e = (error ?? {}) as ErrorLike;
  if (e.name === 'TimeoutError' || e.name === 'AbortError' || e.name === 'APIConnectionTimeoutError') return 'slow';
  const status = e.status ?? e.statusCode;
  if (status === 401 || status === 403) return 'bad_key';
  if (status === 402 || status === 429) return 'no_quota';
  if (status === 404) return 'unknown_model';
  if ((status === 400 || status === 422) && /\bmodels?\b/i.test(e.message ?? '')) return 'unknown_model';
  if (status !== undefined) return 'other';
  const code = e.code ?? e.cause?.code;
  if ((code && NETWORK_CODES.has(code)) || e.message === 'fetch failed') return 'unreachable';
  return 'other';
}

export interface ProbeInput {
  id: ProviderId;
  model: string;
  apiKey: string;
  endpoint?: string;
  signal: AbortSignal;
}

/** One real request with one output token. The provider's own client is used, so this checks what Codoptic will send. */
export async function probeProvider(input: ProbeInput): Promise<void> {
  const cfg: ProviderConfig = { apiKey: input.apiKey, endpoint: input.endpoint, maxTokens: 1 };
  // The FreeRouter check must test FreeRouter itself, not the NVIDIA fallback that can answer in its place.
  const provider = input.id === 'freerouter' ? new FreeRouterProvider(cfg) : makeProvider(input.id, cfg);
  await provider.chat({
    model: input.model,
    messages: [{ role: 'user', content: 'Reply with the word ok.' }],
    maxTokens: 1,
    signal: input.signal,
  });
}

export interface ProviderDeps {
  env: Record<string, string | undefined>;
  /** The key for a provider from the environment, or '' when none is set. */
  keyFor: (id: ProviderId) => string;
  endpointFor: (id: ProviderId) => { ok: true; endpoint?: string } | { ok: false; error: string };
  modelFor: (id: ProviderId) => string;
  probe: (input: ProbeInput) => Promise<void>;
  now: () => number;
}

export const defaultProviderDeps = (env: Record<string, string | undefined> = process.env): ProviderDeps => ({
  env,
  keyFor: (id) => resolveProviderApiKey(id),
  endpointFor: (id) => resolveProviderEndpoint(id, null, null, env),
  modelFor: (id) => getProviderDefaultModel(id),
  probe: probeProvider,
  now: () => Date.now(),
});

/** A provider counts as set up when its key is set. Local models have no key, so their endpoint decides. */
function isConfigured(id: ProviderId, deps: ProviderDeps): boolean {
  if (id === 'local') return Boolean(deps.env.LOCAL_LLM_BASE_URL?.trim());
  return deps.keyFor(id) !== '';
}

function safe(text: string, deps: ProviderDeps): string {
  return withoutAddresses(redactSecretText(text, deps.env as NodeJS.ProcessEnv)).slice(0, 200);
}

/** The providers that have a key in this environment (never the keys). A read of set-up state only: no request is sent to a provider. */
export function configuredProviderIds(env: Record<string, string | undefined> = process.env): ProviderId[] {
  const deps = defaultProviderDeps(env);
  return PROVIDER_IDS.filter((id) => isConfigured(id, deps));
}

/** One result per set-up provider. Providers without a key are not checked, and the check says so only when none are set up. */
export async function checkProviders(deps: ProviderDeps = defaultProviderDeps()): Promise<HealthResult[]> {
  const configured = PROVIDER_IDS.filter((id) => isConfigured(id, deps));
  if (configured.length === 0) {
    return [
      {
        id: 'providers',
        name: 'Model providers',
        status: 'warning',
        found: 'No model provider has a key set in the environment that was checked: the running server\'s, or this shell\'s when no server answered.',
        fix: 'Add a key for at least one provider to the .env.local of the checkout, then run the check again.',
      },
    ];
  }
  return Promise.all(configured.map((id) => checkOneProvider(id, deps)));
}

/** The words of an error without the raw answer around them, which can hold an account id. */
export function plainMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const at = message.indexOf('{');
  if (at === -1) return message;
  try {
    const body = JSON.parse(message.slice(at)) as { error?: { message?: unknown } | string; message?: unknown };
    const said = typeof body.error === 'string' ? body.error : (body.error?.message ?? body.message);
    if (typeof said === 'string' && said.trim()) return said.trim();
  } catch {
    // Not whole JSON: only what stands before it is kept.
  }
  return message.slice(0, at).replace(/[:\s]+$/, '') || 'no explanation was given';
}

async function checkOneProvider(id: ProviderId, deps: ProviderDeps): Promise<HealthResult> {
  const label = PROVIDER_LABEL[id];
  const base = { id: `provider:${id}`, name: `${label} model` };
  const endpoint = deps.endpointFor(id);
  if (!endpoint.ok) {
    return { ...base, status: 'failed', found: safe(endpoint.error, deps), fix: `Fix the ${label} endpoint setting, or remove it to use the default address.` };
  }
  const model = deps.modelFor(id);
  const keyName = PROVIDER_ENV[id];
  const modelName = PROVIDER_MODEL_ENV[id];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  const started = deps.now();
  try {
    await deps.probe({ id, model, apiKey: deps.keyFor(id), endpoint: endpoint.endpoint, signal: controller.signal });
    const elapsed = deps.now() - started;
    const seconds = (elapsed / 1000).toFixed(1);
    if (elapsed > SLOW_ANSWER_MS) {
      return { ...base, status: 'warning', found: `${label} answered the model ${model}, but took ${seconds} seconds.`, fix: 'Try again later, or choose a faster model in Settings.' };
    }
    return { ...base, status: 'ok', found: `${label} answered the model ${model} in ${seconds} seconds.`, fix: null };
  } catch (error) {
    const problem = controller.signal.aborted ? 'slow' : classifyProviderError(error);
    const detail = safe(plainMessage(error), deps);
    switch (problem) {
      case 'bad_key':
        return { ...base, status: 'failed', found: `${label} refused the key (${keyName}).`, fix: `Replace ${keyName} in .env.local with a current key from ${label}.` };
      case 'no_quota':
        return { ...base, status: 'warning', found: `${label} answered, but this key is out of quota or being rate limited.`, fix: `Check the usage and billing limits on the ${label} account, or add another key slot.` };
      case 'unknown_model':
        return { ...base, status: 'failed', found: `${label} does not know the model ${model}.`, fix: `Set ${modelName} to a model that ${label} offers, or remove it to use the default.` };
      case 'unreachable':
        return { ...base, status: 'failed', found: `Codoptic could not reach ${label}.`, fix: 'Check this computer\'s internet connection, and the endpoint setting if you changed it.' };
      case 'slow':
        return { ...base, status: 'warning', found: `${label} did not answer within ${PROBE_TIMEOUT_MS / 1000} seconds.`, fix: 'Try again later, or choose another provider in Settings.' };
      default:
        return { ...base, status: 'failed', found: `${label} returned an error: ${detail}`, fix: `Check ${label}'s status page, then run the check again.` };
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The refusal for a run whose provider has no key. It keeps the plain wording, and names the providers that are set up in this
 * environment (never their keys) with how to choose one, so the person is not left with no working option.
 */
export function providerNotSetUpAnswer(providerId: string, what: string): string {
  const plain = `The "${providerId}" provider is not configured (no API key found), so ${what}. Add a provider key and retry.`;
  let others: ProviderId[] = [];
  try {
    others = configuredProviderIds().filter((id) => id !== providerId);
  } catch {
    // The list is a help. Without it the run must still end with its refusal.
  }
  if (others.length === 0) return plain;
  const names = others.map((id) => `${PROVIDER_LABEL[id]} (${id})`).join(', ');
  return `${plain} Set up here: ${names}. Choose one in the model picker, or run with --provider ${others[0]}.`;
}
