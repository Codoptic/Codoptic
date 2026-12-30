import { getApiKey } from '@/components/code-space/workspace/helpers';
import { getProviderDefaultModel } from '@/lib/agent/utils/provider-models';
import { useDiagramStore } from '@/lib/state/store';
import { startComparison, type ModelChoice, type Outcome } from './runsApi';

/**
 * "Best of several tries" from Code Space: the same task on `tries` copies, the evidence chooses, and the winner is kept when
 * it passes. Each try uses the model already set in the app. Other parts call this; it starts nothing by itself.
 */
export async function startBestTries(input: { projectRoot: string; projectName: string; task: string; tries: number }): Promise<Outcome<{ id: string }>> {
  const { provider } = useDiagramStore.getState();
  const model = (provider.customModel?.trim() || provider.model || getProviderDefaultModel(provider.provider)).trim();
  const target: ModelChoice = {
    providerId: provider.provider,
    model,
    apiKey: provider.apiKey || getApiKey(provider.provider) || undefined,
    endpoint: provider.endpoint?.trim() || undefined,
  };
  return startComparison({
    projectRoot: input.projectRoot,
    projectName: input.projectName,
    task: input.task,
    models: Array.from({ length: input.tries }, () => target),
    choose: 'auto',
  });
}
