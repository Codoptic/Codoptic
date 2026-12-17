import { firstPoolKey, POOL_PREFIXES, type PoolId } from './keyPool';
import type { ProviderId } from './types';

export const PROVIDER_POOL: Record<ProviderId, PoolId> = {
  freerouter: 'freerouter',
  openai: 'openai',
  anthropic: 'anthropic',
  gemini: 'gemini',
  foundry: 'foundry',
  grok: 'grok',
  local: 'local',
  mistral: 'mistral',
  deepseek: 'deepseek',
  nvidia: 'nvidia',
  openrouter: 'openrouter',
};

/**
 * Resolve the API key for a provider: an explicit UI key wins, then any numbered env
 * slot (`FREE_ROUTER_API_KEY`, `FREE_ROUTER_API_KEY_1..N`, …). Pool-backed providers
 * rotate across every slot at call time; this value only proves one is configured.
 */
export function resolveProviderApiKey(id: ProviderId, explicit?: string): string {
  return firstPoolKey(PROVIDER_POOL[id], explicit);
}

/** Every env var name a provider reads its keys from, for error messages. */
export function providerKeyHint(id: ProviderId): string {
  const prefixes = POOL_PREFIXES[PROVIDER_POOL[id]];
  return `${prefixes[0]} (or ${prefixes[0]}_1..N)`;
}

