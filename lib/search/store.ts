import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { SEARXNG_ADDRESS_MAX } from '@/lib/search/limits';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { codopticEnv, collectPoolKeyEntries, getKeyPool, POOL_PREFIXES } from '@/lib/agent/providers/keyPool';

/**
 * Search keys the person adds in Settings, and the DuckDuckGo switch. Both live in the Codoptic state folder, never in a
 * repository. Keys are write-only: nothing here returns a key value, only how many were added.
 */

export const OWN_SEARCH_PROVIDERS = ['exa', 'tavily', 'brave', 'firecrawl'] as const;
export type OwnSearchProvider = (typeof OWN_SEARCH_PROVIDERS)[number];

const KeysSchema = z.object({
  exa: z.array(z.string().max(500)).default([]),
  tavily: z.array(z.string().max(500)).default([]),
  brave: z.array(z.string().max(500)).default([]),
  firecrawl: z.array(z.string().max(500)).default([]),
});
const SettingsSchema = z.object({
  duckduckgo: z.boolean().default(false),
  searxng: z.object({ enabled: z.boolean().default(false), address: z.string().max(SEARXNG_ADDRESS_MAX).default('') }).default({ enabled: false, address: '' }),
});
export type SearchSettingsFile = z.infer<typeof SettingsSchema>;

export type SearchKeyStore = Record<OwnSearchProvider, string[]>;

export function searchFolder(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'search');
}

async function readJson(name: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(path.join(searchFolder(), name), 'utf8'));
  } catch {
    return {};
  }
}

export async function readSearchKeys(): Promise<SearchKeyStore> {
  const parsed = KeysSchema.safeParse(await readJson('keys.json'));
  return parsed.success ? parsed.data : { exa: [], tavily: [], brave: [], firecrawl: [] };
}

export async function readSearchSettings(): Promise<SearchSettingsFile> {
  const parsed = SettingsSchema.safeParse(await readJson('settings.json'));
  return parsed.success ? parsed.data : SettingsSchema.parse({});
}

export async function readDuckDuckGoEnabled(): Promise<boolean> {
  return (await readSearchSettings()).duckduckgo;
}

export async function setDuckDuckGoEnabled(on: boolean): Promise<void> {
  await writeStore('settings.json', { ...(await readSearchSettings()), duckduckgo: on });
}

export async function readSearxngSettings(): Promise<SearchSettingsFile['searxng']> {
  return (await readSearchSettings()).searxng;
}

/** Changes only the given SearXNG fields. `enabled` means the managed container is wanted. */
export async function setSearxngSettings(patch: Partial<SearchSettingsFile['searxng']>): Promise<void> {
  const all = await readSearchSettings();
  await writeStore('settings.json', { ...all, searxng: { ...all.searxng, ...patch } });
}

async function writeStore(name: string, value: unknown): Promise<void> {
  await fs.mkdir(searchFolder(), { recursive: true, mode: 0o700 });
  await writeFileAtomic(path.join(searchFolder(), name), `${JSON.stringify(value, null, 2)}\n`, 0o600);
}

/** Adds a key to a provider. Returns false when the key was empty, malformed or already there. */
export async function addSearchKey(provider: OwnSearchProvider, raw: string): Promise<boolean> {
  const key = raw.trim();
  if (!key || /\s/.test(key)) return false;
  const store = await readSearchKeys();
  if (store[provider].includes(key)) return false;
  store[provider] = [...store[provider], key];
  await writeStore('keys.json', store);
  return true;
}

/** Removes the key at a position in the provider's list (0 is the first key added here). */
export async function removeSearchKey(provider: OwnSearchProvider, index: number): Promise<boolean> {
  const store = await readSearchKeys();
  if (!Number.isInteger(index) || index < 0 || index >= store[provider].length) return false;
  store[provider] = store[provider].filter((_, i) => i !== index);
  await writeStore('keys.json', store);
  return true;
}

/** The pool for a provider: environment keys first, then the keys added in Settings. */
export async function ownSearchPool(provider: OwnSearchProvider) {
  const added = (await readSearchKeys())[provider];
  return getKeyPool(provider, { extraEntries: added.map((key) => ({ key, name: 'added in Settings' })) });
}

/** Whether any own search key is configured, so web_search can run without FreeRouter. */
export async function anyOwnSearchKey(): Promise<boolean> {
  const env = codopticEnv();
  const store = await readSearchKeys();
  return OWN_SEARCH_PROVIDERS.some((p) => collectPoolKeyEntries(POOL_PREFIXES[p], env).length > 0 || store[p].length > 0);
}

export type ProviderState = 'env' | 'added' | 'none';

/** What the Search section shows: where each provider's keys come from and how many were added here. */
export async function searchSettingsView() {
  const env = codopticEnv();
  const store = await readSearchKeys();
  const providers = OWN_SEARCH_PROVIDERS.map((id) => {
    const fromEnv = collectPoolKeyEntries(POOL_PREFIXES[id], env).length;
    const added = store[id].length;
    const state: ProviderState = fromEnv ? 'env' : added ? 'added' : 'none';
    return { id, state, fromEnv, added };
  });
  const settings = await readSearchSettings();
  return { providers, duckduckgo: settings.duckduckgo, searxng: settings.searxng };
}
export type SearchSettingsView = Awaited<ReturnType<typeof searchSettingsView>>;
