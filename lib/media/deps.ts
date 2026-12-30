/** The runner's dependencies for this app: the real store, the saved keys, this Mac's picture program and its settings. */
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { type Availability } from './catalog';
import { localEndpointFor, localRunner } from './localSetup';
import type { RunnerDeps } from './runner';
import { readMediaSettings } from './settings';
import { JobStore } from './store';
import type { MediaProvider } from './types';

export interface PicturesDeps extends RunnerDeps {
  monthlyPaidCapUsd?: number;
  availability: Availability;
}

export async function picturesDeps(): Promise<PicturesDeps> {
  const settings = await readMediaSettings();
  const key = (provider: MediaProvider) => resolveProviderApiKey(provider);
  return {
    store: new JobStore(),
    keyOf: key,
    baseUrlOf: (provider: MediaProvider) => (provider === 'local' ? localEndpointFor(settings) : ''),
    ensureLocal: () => localRunner().acquire(),
    stopLocal: () => localRunner().stop(),
    monthlyPaidCapUsd: settings.monthlyPaidCapUsd ?? undefined,
    availability: { key, localEndpoint: localEndpointFor(settings) },
  };
}
