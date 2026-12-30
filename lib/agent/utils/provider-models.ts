import type { ProviderId } from '../providers/types';
import { isModelMissing } from './modelMissing';

/**
 * FreeRouter models. Aliases route across healthy free-tier upstreams; pinned ids never
 * change model. Live list: GET {FREE_ROUTER_BASE_URL}/models (verified 17 Dec 2026).
 */
export const FREE_ROUTER_MODELS = [
  // Measured 20 Dec 2026 (tool turn, two runs each): Nemotron 3.5 Super VL 4.2-4.6 s and gpt-oss-120b
  // 4.0-4.2 s, both correct on tool calls; the fr-code alias 10.6-26.7 s. Nemotron 3 Ultra, the default
  // until then, is refused by the gateway (400 upstream_request_rejected) and by direct NIM (DEGRADED).
  // The first entry is the default. It tries DeepSeek V4.1 Flash first and Super VL next (freeRouterModelLadder),
  // and sends screenshots to Super VL, which reads them.
  'fr-code',
  'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b',
  'groq/openai/gpt-oss-120b',
  'fr-quality',
  'fr-auto',
  'fr-fast',
  'google/gemini-3.6-flash',
  'google/gemini-3.5-flash',
  'nvidia/nvidia/nemotron-3-ultra-550b-a55b',
  'openrouter/nvidia/nemotron-3-ultra-550b-a55b:free',
  'openrouter/cohere/north-mini-code:free',
  'tokenharbor/deepseek-v4.1-flash:free',
  'mistral/ministral-14b-2512',
  'matilda/matilda',
] as const;

export const OPENAI_MODELS = [
  'gpt-5.5',
  'gpt-5.3-codex',
  'gpt-5.4-mini',
  'gpt-4o',
  'gpt-5-nano',
] as const;

export const ANTHROPIC_MODELS = ['opus-4.7', 'sonnet-4.6', 'haiku-4.5'] as const;

export const GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-3.1-pro-preview', 'gemini-3.5-flash', 'gemini-3.1-flash-lite'] as const;
export const GROK_MODELS = ['grok-3', 'grok-3-mini', 'grok-2-1212', 'grok-2-vision-1212'] as const;
export const MISTRAL_MODELS = ['mistral-large', 'mistral-medium', 'mistral-small'] as const;
export const DEEPSEEK_MODELS = ['deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-r1', 'deepseek-v3'] as const;
export const NVIDIA_MODELS = [
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'moonshotai/kimi-k3.1-pro',
  'z-ai/glm-5.3-flash',
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'poolside/laguna-xs-2.1',
] as const;

export const PROVIDER_DEFAULTS: Record<ProviderId, string> = {
  freerouter: 'fr-code',
  openai: 'gpt-5.5',
  anthropic: 'opus-4.7',
  gemini: 'gemini-2.5-flash',
  foundry: '',
  grok: 'grok-3',
  local: '',
  mistral: 'mistral-large',
  deepseek: 'deepseek-v4-pro',
  nvidia: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  openrouter: '',
};

export const PROVIDER_MODEL_ENV: Record<ProviderId, string> = {
  freerouter: 'FREE_ROUTER_MODEL',
  openai: 'OPENAI_MODEL',
  anthropic: 'CLAUDE_MODEL',
  gemini: 'GEMINI_MODEL',
  foundry: 'FOUNDRY_MODEL',
  grok: 'GROK_MODEL',
  local: 'LOCAL_MODEL',
  mistral: 'MISTRAL_MODEL',
  deepseek: 'DEEPSEEK_MODEL',
  nvidia: 'NVIDIA_NIM_MODEL',
  openrouter: 'OPENROUTER_MODEL',
};

export function getProviderDefaultModel(provider: ProviderId): string {
  const envVar = PROVIDER_MODEL_ENV[provider];
  const value = envVar ? process.env[envVar]?.trim() : '';
  // Motivation vs Logic: wire .env overrides into the default so users can preload a model that actually exists for their key.
  return value || PROVIDER_DEFAULTS[provider];
}

/** Providers whose model is typed free-form (deployment names, arbitrary gateway ids). */
export const CUSTOM_MODEL_PROVIDERS: readonly ProviderId[] = ['foundry', 'deepseek', 'openrouter'];

/** True when the UI should show a free-text model field instead of a model dropdown. */
export function providerUsesCustomModel(provider: ProviderId): boolean {
  return CUSTOM_MODEL_PROVIDERS.includes(provider);
}

/** Low-latency model for background roles (session titles, compaction summaries). */
export const PROVIDER_FAST_MODELS: Partial<Record<ProviderId, string>> = {
  freerouter: 'groq/openai/gpt-oss-120b',
  nvidia: 'nvidia/nemotron-3.5-lightning-30b-a3b',
};

/** Fast-role model for a provider, falling back to the session's own model. */
/**
 * The model a provider moves to when it refuses the requested one (retired, degraded upstream). For FreeRouter it is
 * the fr-code alias, which the gateway routes to whichever upstream is healthy: slower than a pinned model, but it
 * does not go away with one upstream. Aliases get no rescue (the gateway already reroutes them).
 * FREE_ROUTER_RESCUE_MODEL overrides it; "off" turns it off.
 */
export function getProviderRescueModel(provider: ProviderId, model: string, env: Record<string, string | undefined> = process.env): string | null {
  if (provider !== 'freerouter') return null;
  const configured = env.FREE_ROUTER_RESCUE_MODEL?.trim();
  if (configured && ['off', 'none', '0', 'false'].includes(configured.toLowerCase())) return null;
  if (/^fr-/.test(model.trim())) return null;
  return configured || 'fr-code';
}

export function getProviderFastModel(provider: ProviderId, sessionModel: string): string {
  const envName = provider === 'freerouter' ? 'FREE_ROUTER_FAST_MODEL' : provider === 'nvidia' ? 'NVIDIA_NIM_FAST_MODEL' : '';
  const fromEnv = envName && typeof process !== 'undefined' ? process.env[envName]?.trim() : '';
  const fast = fromEnv || PROVIDER_FAST_MODELS[provider];
  // A fast model this key cannot use (not found) is skipped for a while: the session's own model does the work.
  if (!fast || isModelMissing(fast)) return sessionModel;
  return fast;
}
