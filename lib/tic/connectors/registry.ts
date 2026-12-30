/**
 * Looks a tool server up by what it does, in the public MCP registry. Results are data from outside: names, publishers and
 * descriptions are shown as they are, and nothing found is installed, started or connected by this module.
 */
export const REGISTRY_BASE = 'https://registry.modelcontextprotocol.io';

export interface RegistryHit {
  name: string;
  description: string;
  /** Who publishes it, from its name (the namespace it is published under). */
  publisher: string;
  /** A remote address (https) it talks to, if it has one. */
  address?: string;
  /** A package it would run on this Mac, if it has one. Shown only; never run here. */
  package?: string;
}

export type RegistrySearch = { ok: true; hits: RegistryHit[] } | { ok: false; reason: string };

const clip = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Parses the registry's answer, keeping only fields of the expected kind. */
export function parseRegistry(body: unknown): RegistryHit[] {
  const servers = (body as { servers?: unknown })?.servers;
  if (!Array.isArray(servers)) return [];
  const hits: RegistryHit[] = [];
  for (const entry of servers.slice(0, 10)) {
    const server = (entry as { server?: Record<string, unknown> })?.server;
    const name = clip(server?.name, 120);
    if (!name) continue;
    const namespace = name.split('/')[0] ?? name;
    const remotes = Array.isArray(server?.remotes) ? (server?.remotes as Array<{ url?: unknown }>) : [];
    const address = remotes.map((remote) => clip(remote?.url, 300)).find((url) => /^https:\/\//.test(url));
    const packages = Array.isArray(server?.packages) ? (server?.packages as Array<{ identifier?: unknown; registryType?: unknown }>) : [];
    const pkg = packages.map((item) => `${clip(item?.registryType, 20)} ${clip(item?.identifier, 200)}`.trim()).find((text) => text.length > 1);
    hits.push({
      name,
      description: clip(server?.description, 300),
      publisher: namespace.replace(/^io\.github\./, '').replace(/^com\./, ''),
      ...(address ? { address } : {}),
      ...(pkg ? { package: pkg } : {}),
    });
  }
  return hits;
}

export async function searchRegistry(query: string, fetchFn: typeof fetch = fetch, base = REGISTRY_BASE): Promise<RegistrySearch> {
  const q = query.replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!q) return { ok: false, reason: 'Say what the tool should do, or its name.' };
  if (!/^https:\/\//.test(base)) return { ok: false, reason: 'The registry must be reached over https.' };
  const url = `${base}/v0/servers?search=${encodeURIComponent(q)}&limit=5`;
  try {
    const response = await fetchFn(url, { signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } });
    if (!response.ok) return { ok: false, reason: `The registry did not answer (${response.status}).` };
    return { ok: true, hits: parseRegistry(await response.json()) };
  } catch {
    return { ok: false, reason: 'The registry could not be reached.' };
  }
}
