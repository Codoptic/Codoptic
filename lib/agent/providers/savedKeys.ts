import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { withFileLock } from '@/lib/code-space/runtime/fileLock';
import { codopticEnv, collectPoolKeys, POOL_PREFIXES } from './keyPool';
import { PROVIDER_POOL } from './credentials';
import type { ProviderId } from './types';

/**
 * A model provider's key saved from Settings (the phone's API keys page included). One key per provider, in the Codoptic
 * state folder, 0600, never in a repository. The environment wins: a key set there is used first, and the saved one is only
 * the fallback. Write-only: nothing here returns a key, only whether one is held and where it came from.
 */

const KEY = /^\S{8,500}$/;
const StoreSchema = z.record(z.string(), z.string().regex(KEY)).default({});

export function savedKeysFile(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'providers', 'keys.json');
}

/** The saved keys, or none when the file is missing or not readable. Synchronous: the key is looked up while a request is being built. */
function readStore(): Record<string, string> {
  try {
    const parsed = StoreSchema.safeParse(JSON.parse(readFileSync(savedKeysFile(), 'utf8')));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** The key saved for a provider, or ''. Used only as the fallback after the environment. */
export function savedProviderKey(id: string): string {
  return readStore()[id] ?? '';
}

/** The saved key as a pool entry, so every call through the key pool can use it. */
export function savedProviderEntries(id: string): Array<{ key: string; name: string }> {
  const key = savedProviderKey(id);
  return key ? [{ key, name: 'saved in Settings' }] : [];
}

/** Saves or replaces a provider's key. Returns a reason when the key's shape is wrong; the reason never repeats the key. */
export async function saveProviderKey(id: ProviderId, key: string): Promise<string | null> {
  if (!KEY.test(key)) return 'A key is 8 to 500 characters with no spaces or line breaks.';
  // One change at a time: two saved together would each write back the list without the other.
  await withFileLock(savedKeysFile(), () => writeFileAtomic(savedKeysFile(), `${JSON.stringify({ ...readStore(), [id]: key }, null, 2)}\n`, 0o600));
  return null;
}

/** Removes the saved key for a provider. The environment's key, if any, is not touched. */
export async function removeProviderKey(id: ProviderId): Promise<boolean> {
  return withFileLock(savedKeysFile(), async () => {
    const store = readStore();
    if (!(id in store)) return false;
    delete store[id];
    await writeFileAtomic(savedKeysFile(), `${JSON.stringify(store, null, 2)}\n`, 0o600);
    return true;
  });
}

export type ProviderKeyState = 'env' | 'saved' | 'none';

/** Where a provider's key comes from: the environment (which wins), a saved key, or nothing. */
export function providerKeyState(id: ProviderId): { state: ProviderKeyState; fromEnv: boolean } {
  const fromEnv = collectPoolKeys(POOL_PREFIXES[PROVIDER_POOL[id]], codopticEnv()).length > 0;
  if (fromEnv) return { state: 'env', fromEnv };
  return { state: savedProviderKey(id) ? 'saved' : 'none', fromEnv };
}
