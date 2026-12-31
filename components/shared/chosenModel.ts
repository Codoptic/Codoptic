import { resolveApiKey, resolveModel } from '@/components/code-space/workspace/runProvider';
import type { ModelChoice } from '@/components/runs/runsApi';
import { getProviderDefaultModel } from '@/lib/agent/utils/provider-models';
import { useDiagramStore } from '@/lib/state/store';

/**
 * The model chosen in the app, as every request that uses one must send it. The server cannot see the choice: a chat that leaves
 * it out quietly runs on FreeRouter, whatever the person picked. Codesign and Costudio both did (31 Dec 2026).
 */
export function chosenModel(): ModelChoice {
  // Loaded by every page as it opens; asked again here so a request made in that same moment has it too.
  useDiagramStore.getState().hydrateProvider();
  const { provider } = useDiagramStore.getState();
  return {
    providerId: provider.provider,
    model: resolveModel(provider).trim() || getProviderDefaultModel(provider.provider),
    apiKey: resolveApiKey(provider) || undefined,
    endpoint: (provider.provider === 'local' ? provider.localBaseUrl : provider.endpoint)?.trim() || undefined,
  };
}
