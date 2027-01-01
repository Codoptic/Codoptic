import { getDefaultProvider } from '@/lib/agent/providers';
import type { ProviderId } from '@/lib/agent/providers/types';
import { setUpProvider } from '@/lib/code-space/cli/serverProvider';
import { configuredProviderIds } from './providers';

/**
 * The provider for work that names none: a run another program starts, a schedule, an issue that becomes a pull request, a report.
 * It is the server's default when that one is set up, and otherwise the first that is. These all asked FreeRouter, whatever was set
 * up, so on a Mac with only an NVIDIA key each of them ended at once with "no API key found" (2 January 2027).
 */
export const unnamedProvider = (): ProviderId => setUpProvider(getDefaultProvider(), configuredProviderIds()) as ProviderId;
