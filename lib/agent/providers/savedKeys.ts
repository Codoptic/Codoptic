import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { withFileLock } from '@/lib/code-space/runtime/fileLock';
import { codopticEnv, collectPoolKeys, POOL_PREFIXES } from './keyPool';
import { PROVIDER_POOL } from './credentials';
import { KEY, readStore, savedKeysFile, savedProviderKey } from './savedKeyStore';
import type { ProviderId } from './types';

export { savedKeysFile, savedProviderEntries, savedProviderKey } from './savedKeyStore';

/**
 * A model provider's key saved from Settings (the phone's API keys page included). One key per provider, in the Codoptic
 * state folder, 0600, never in a repository. The environment wins: a key set there is used first, and the saved one is only
 * the fallback. Write-only: nothing here returns a key, only whether one is held and where it came from.
 */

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
