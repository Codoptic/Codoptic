import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStateBase } from '@/lib/code-space/projectStateDir';
import { withFileLock } from '@/lib/code-space/runtime/fileLock';
import { writeFileAtomic } from '../atomicWrite';
import { mcpServerFingerprint } from '../mcpApproval';
import type { McpServerSpec } from './configFile';

/** What a server offered when a run last connected it. */
export interface ServerOffers {
  prompts: Array<{ name: string; description: string; arguments: string[] }>;
  resources: Array<{ uri: string; name: string; description: string; mimeType: string }>;
}

const EMPTY: ServerOffers = { prompts: [], resources: [] };
const MAX_OFFERS = 200;
const MAX_SERVERS = 200;

/**
 * Kept on disk under the fingerprint of the server's exact configuration, so the `/` list can show it after a restart and from
 * another route's module. The configuration itself is not stored: it can hold secrets.
 */
const file = () => path.join(projectStateBase(), 'mcp-offers.json');

async function readAll(): Promise<Record<string, ServerOffers>> {
  try {
    const value: unknown = JSON.parse(await fs.readFile(file(), 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, ServerOffers>) : {};
  } catch {
    return {};
  }
}

export async function rememberOffers(spec: McpServerSpec, offers: ServerOffers): Promise<void> {
  const key = mcpServerFingerprint(spec);
  const next: ServerOffers = { prompts: offers.prompts.slice(0, MAX_OFFERS), resources: offers.resources.slice(0, MAX_OFFERS) };
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await withFileLock(file(), async () => {
    const all = await readAll();
    if (JSON.stringify(all[key] ?? EMPTY) === JSON.stringify(next)) return;
    delete all[key];
    // The newest goes last, so the oldest is what falls off.
    const kept = [...Object.entries(all), [key, next] as const].slice(-MAX_SERVERS);
    await writeFileAtomic(file(), JSON.stringify(Object.fromEntries(kept)), 0o600);
  });
}

export async function offersOf(specs: readonly McpServerSpec[]): Promise<Array<{ spec: McpServerSpec; offers: ServerOffers }>> {
  const all = await readAll();
  return specs.flatMap((spec) => {
    const offers = all[mcpServerFingerprint(spec)];
    return offers && Array.isArray(offers.prompts) && Array.isArray(offers.resources) ? [{ spec, offers }] : [];
  });
}
