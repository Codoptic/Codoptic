import { fetchWithTimeout, type FetchWithTimeoutInit } from './fetchWithTimeout';
import type { ServerResourceRef } from '@/lib/code-space/mentions/serverResourceMentions';

type Fetcher = (input: RequestInfo | URL, init?: FetchWithTimeoutInit) => Promise<Response>;

/** The approved tool servers' resources for the `@` picker. Resolves ok=false (never throws) so the picker simply offers none. */
export async function fetchServerResources(rootPath: string, fetcher: Fetcher = fetchWithTimeout): Promise<{ ok: true; resources: ServerResourceRef[] } | { ok: false }> {
  try {
    const response = await fetcher('/api/code-space/mcp/resources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootPath }),
    });
    const payload = (await response.json().catch(() => null)) as { resources?: unknown } | null;
    if (!response.ok || !payload || !Array.isArray(payload.resources)) return { ok: false };
    const resources = payload.resources.filter(
      (item): item is ServerResourceRef => typeof item === 'object' && item !== null && typeof (item as ServerResourceRef).server === 'string' && typeof (item as ServerResourceRef).uri === 'string' && typeof (item as ServerResourceRef).name === 'string',
    );
    return { ok: true, resources };
  } catch {
    return { ok: false };
  }
}
