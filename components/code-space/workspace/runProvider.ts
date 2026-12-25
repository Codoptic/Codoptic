import { providerUsesCustomModel } from '@/lib/agent/utils/provider-models';
import type { useDiagramStore } from '@/lib/state/store';
import { getApiKey } from './helpers';

/** The provider settings the page holds, as a run and a side question each read them. */
export type ProviderSettings = ReturnType<typeof useDiagramStore.getState>['provider'];

/** The model a run or side question uses for the current provider. */
export function resolveModel(provider: ProviderSettings): string {
  if (providerUsesCustomModel(provider.provider)) return provider.customModel ?? provider.model;
  if (provider.provider === 'local') return provider.localModelName ?? '';
  return provider.model;
}

/** The API key for the current provider (a local provider keeps its own). */
export function resolveApiKey(provider: ProviderSettings): string {
  return provider.provider === 'local' ? (provider.localApiKey ?? '') : (provider.apiKey || getApiKey(provider.provider));
}
