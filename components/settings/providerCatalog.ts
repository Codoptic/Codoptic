import {
  OPENAI_MODELS,
  ANTHROPIC_MODELS,
  GEMINI_MODELS,
  GROK_MODELS,
  MISTRAL_MODELS,
  DEEPSEEK_MODELS,
  FREE_ROUTER_MODELS,
  NVIDIA_MODELS,
  providerUsesCustomModel,
} from '@/lib/agent/utils/provider-models';
import type { ProviderId } from '@/lib/agent/providers/types';
import type { ProviderCheck, ProviderConfig } from '@/lib/state/store';

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  /** Environment variable the server reads when no key is typed here. Empty for a local server. */
  envVar: string;
  /** Setup guidance shown under the chosen provider in Settings. */
  note: string;
}

export const PROVIDERS: ProviderInfo[] = [
  {
    id: 'freerouter',
    label: 'FreeRouter',
    envVar: 'FREE_ROUTER_API_KEY',
    note: 'Default gateway. Rotates FREE_ROUTER_API_KEY_1..N and falls back to NVIDIA NIM when the gateway is down.',
  },
  { id: 'openai', label: 'OpenAI', envVar: 'OPENAI_API_KEY', note: 'Models degrade in capability from top to bottom.' },
  { id: 'anthropic', label: 'Anthropic', envVar: 'CLAUDE_API_KEY', note: 'Models degrade in capability from top to bottom.' },
  { id: 'gemini', label: 'Gemini', envVar: 'GEMINI_API_KEY', note: 'Models degrade in capability from top to bottom.' },
  { id: 'grok', label: 'xAI Grok', envVar: 'GROK_API_KEY', note: 'Fast multi-modal chat with Grok-family defaults.' },
  { id: 'mistral', label: 'Mistral', envVar: 'MISTRAL_API_KEY', note: 'High-throughput Mistral models with the same chat contract.' },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    envVar: 'DEEPSEEK_API_KEY',
    note: 'Pick a DeepSeek model; endpoint defaults to https://api.deepseek.com.',
  },
  { id: 'nvidia', label: 'NVIDIA NIM', envVar: 'NVIDIA_NIM_API_KEY', note: 'Direct NIM API; rotates NVIDIA_NIM_API_KEY_1..N.' },
  { id: 'foundry', label: 'Azure Foundry', envVar: 'FOUNDRY_API_KEY', note: 'Provide the deployment name for your custom model.' },
  { id: 'openrouter', label: 'Open Router', envVar: 'OPENROUTER_API_KEY', note: 'Provide an OpenRouter model name and API URL.' },
  { id: 'local', label: 'Local Model', envVar: '', note: 'Models on your own machine or network: Ollama, vLLM, LM Studio, llama.cpp, SGLang, MLX, Jan, LocalAI.' },
];

export const MODELS_BY_PROVIDER: Record<string, readonly string[]> = {
  freerouter: FREE_ROUTER_MODELS,
  nvidia: NVIDIA_MODELS,
  openai: OPENAI_MODELS,
  anthropic: ANTHROPIC_MODELS,
  gemini: GEMINI_MODELS,
  foundry: [],
  grok: GROK_MODELS,
  mistral: MISTRAL_MODELS,
  deepseek: DEEPSEEK_MODELS,
  openrouter: [],
};

/** Providers whose model is a name the person types, with an endpoint they set. */
export const CUSTOM_ENDPOINT_PROVIDERS: ProviderId[] = ['foundry', 'openrouter'];

export function providerInfo(id: ProviderId): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0]!;
}

/** The model the next run will use, in words a person reads. */
export function modelInUse(provider: ProviderConfig): string {
  if (provider.provider === 'local') return provider.localModelName?.trim() || 'no model name set';
  if (providerUsesCustomModel(provider.provider)) return provider.customModel?.trim() || 'no model name set';
  return provider.model;
}

export type ProviderStatus = 'ready' | 'key-set' | 'needs-key' | 'unreachable' | 'untested';

export const STATUS_WORDS: Record<ProviderStatus, string> = {
  ready: 'Ready',
  'key-set': 'Key set',
  'needs-key': 'Needs a key',
  unreachable: 'Unreachable',
  untested: 'Not checked yet',
};

/**
 * What the status means for the next run. A check in this session wins. Without one, a typed key is "not checked yet", a key
 * in .env.local is "key set", and neither is "needs a key". Until the server has said which it holds, nothing is claimed.
 */
export function providerStatus(provider: ProviderConfig, check?: ProviderCheck, onServer: ReadonlySet<string> | null = null): ProviderStatus {
  if (check) return check.ok ? 'ready' : 'unreachable';
  if (provider.provider === 'local') return 'untested';
  if (provider.apiKey.trim() || !onServer) return 'untested';
  return onServer.has(provider.provider) ? 'key-set' : 'needs-key';
}

/**
 * The provider fields every run sends to the server. Local servers use their own address, model
 * name, key and sampling settings; the other providers use the model list or the typed model name.
 */
export function providerRunFields(provider: ProviderConfig) {
  const local = provider.provider === 'local';
  return {
    provider: provider.provider,
    model: local
      ? provider.localModelName ?? ''
      : providerUsesCustomModel(provider.provider)
        ? provider.customModel ?? ''
        : provider.model,
    apiKey: (local ? provider.localApiKey : provider.apiKey) || undefined,
    endpoint: (local ? provider.localBaseUrl : provider.endpoint) || undefined,
    ...(local && provider.localTemperature !== undefined ? { temperature: provider.localTemperature } : {}),
  };
}
