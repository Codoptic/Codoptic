import type { PluginAction, PluginAnswer, PluginsView } from '@/lib/plugins/types';

/** The page can say why it could not load: no network, or the service failed. */
export class PluginsLoadError extends Error {
  constructor(readonly kind: 'offline' | 'failed') {
    super(kind === 'offline' ? 'No network.' : 'Codoptic could not load your apps.');
  }
}

/** The app list and what is connected, from GET /api/plugins. */
export async function loadPlugins(fetcher: typeof fetch = fetch): Promise<PluginsView> {
  let response: Response;
  try {
    response = await fetcher('/api/plugins', { method: 'GET', cache: 'no-store', headers: { accept: 'application/json' } });
  } catch {
    throw new PluginsLoadError('offline');
  }
  if (!response.ok) throw new PluginsLoadError('failed');
  return (await response.json()) as PluginsView;
}

/** One change, sent to POST /api/plugins. A network failure is said plainly, and nothing is assumed to have changed. */
export async function sendPlugins(action: PluginAction, fetcher: typeof fetch = fetch): Promise<PluginAnswer> {
  let response: Response;
  try {
    response = await fetcher('/api/plugins', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action) });
  } catch {
    return { ok: false, says: 'No network. Nothing was changed.' };
  }
  try {
    const answer = (await response.json()) as PluginAnswer;
    if (typeof answer === 'object' && answer !== null && 'ok' in answer) return answer;
  } catch {
    // Fall through to the plain line below.
  }
  return { ok: false, says: 'Codoptic could not do that. Try again.' };
}
