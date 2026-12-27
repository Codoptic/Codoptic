import { z } from 'zod';
import type { ActResult } from './types';
import { makeProvider, resolveProviderApiKey, resolveProviderEndpoint } from '@/lib/agent/providers';
import { removeProviderKey, providerKeyState, saveProviderKey } from '@/lib/agent/providers/savedKeys';
import { REMOTE_PROVIDER_IDS } from '@/lib/agent/providers/schema';
import { getProviderDefaultModel } from '@/lib/agent/utils/provider-models';
import { testSearchProvider } from '@/lib/search/webSearch';
import { redactSecretText } from '@/lib/security/secrets';
import { addSearchKey, OWN_SEARCH_PROVIDERS, readSearchKeys, removeSearchKey, searchSettingsView, type OwnSearchProvider } from '@/lib/search/store';

/**
 * The API keys page. A key is only ever written, replaced or removed: nothing here returns one, a part of one, or its length.
 * Model providers keep one saved key each; search services keep a list on the Mac, so the phone replaces a list only when
 * it holds at most one key, and otherwise says to change them on the Mac.
 */

/** The passkey confirmation the gateway sets for a key change. It is needed every time, for each save or removal. */
export const KEY_CONFIRM = 'api-key';

export const KEY_PROVIDERS = [...REMOTE_PROVIDER_IDS, ...OWN_SEARCH_PROVIDERS] as const;
export type KeyProvider = (typeof KEY_PROVIDERS)[number];
const isSearch = (id: string): id is OwnSearchProvider => (OWN_SEARCH_PROVIDERS as readonly string[]).includes(id);

export async function keysView() {
  const search = await searchSettingsView();
  const searchStore = await readSearchKeys();
  return {
    model: REMOTE_PROVIDER_IDS.map((id) => {
      const { state } = providerKeyState(id);
      return { id, state, kind: 'model' as const };
    }),
    search: search.providers.map((item) => ({
      id: item.id,
      kind: 'search' as const,
      state: item.state,
      saved: searchStore[item.id].length,
    })),
  };
}

/** The message for a key that cannot be saved. It says what is wrong, never repeats the key. */
const SHAPE = 'A key is 8 to 500 characters with no spaces or line breaks.';

export async function saveKey(provider: KeyProvider, key: string): Promise<ActResult> {
  if (isSearch(provider)) {
    // Checked first, so a bad key never removes the one already saved.
    if (!/^\S{8,500}$/.test(key)) return { ok: false, code: 'not_possible', said: SHAPE };
    const saved = (await readSearchKeys())[provider];
    if (saved.length > 1) return { ok: false, code: 'not_possible', said: 'Several keys are saved for this service on your Mac. Change them there.' };
    if (saved.length === 1 && saved[0] === key) return { ok: true, said: 'Saved. It is used the next time a search needs it.' };
    if (saved.length === 1) await removeSearchKey(provider, 0);
    const added = await addSearchKey(provider, key);
    return added ? { ok: true, said: 'Saved. It is used the next time a search needs it.' } : { ok: false, code: 'not_possible', said: 'That key could not be saved.' };
  }
  const problem = await saveProviderKey(provider, key);
  if (problem) return { ok: false, code: 'not_possible', said: problem };
  const { fromEnv } = providerKeyState(provider);
  return { ok: true, said: fromEnv ? 'Saved. The key in your Mac’s environment is still used first.' : 'Saved. It is used the next time a model is asked.' };
}

export async function removeKey(provider: KeyProvider): Promise<ActResult> {
  if (isSearch(provider)) {
    const saved = (await readSearchKeys())[provider];
    if (!saved.length) return { ok: false, code: 'not_possible', said: 'There is no saved key to remove.' };
    if (saved.length > 1) return { ok: false, code: 'not_possible', said: 'Several keys are saved for this service on your Mac. Remove them there.' };
    await removeSearchKey(provider, 0);
    return { ok: true, said: 'Removed. A key set in your Mac’s environment is not touched.' };
  }
  const removed = await removeProviderKey(provider);
  return removed ? { ok: true, said: 'Removed. A key set in your Mac’s environment is not touched.' } : { ok: false, code: 'not_possible', said: 'There is no saved key to remove.' };
}

export const KeyProviderSchema = z.enum(KEY_PROVIDERS);

/**
 * The Mac's own check for a key, run for the phone's Test: one short real request, the same one the Mac's settings send.
 * It says works, or the plain reason. The key itself is taken out of any reason before it is returned.
 */
export async function checkKey(provider: KeyProvider): Promise<ActResult> {
  const fail = (said: string): ActResult => ({ ok: false, code: 'not_possible', said });
  if (isSearch(provider)) {
    try {
      return { ok: true, said: await testSearchProvider(provider) };
    } catch (error) {
      return fail(redactSecretText(error instanceof Error ? error.message : 'The test search failed.'));
    }
  }
  const apiKey = resolveProviderApiKey(provider);
  if (!apiKey) return fail('No key is set for this model yet. Save one first.');
  const endpoint = resolveProviderEndpoint(provider, undefined, undefined);
  if (!endpoint.ok) return fail(endpoint.error);
  const clean = (text: string) => redactSecretText(text.split(apiKey).join('[key]'));
  try {
    const result = await makeProvider(provider, { apiKey, endpoint: endpoint.endpoint }).validate(getProviderDefaultModel(provider));
    return result.ok ? { ok: true, said: 'Works. The key was accepted.' } : fail(clean(result.error ?? 'The provider did not accept the key.'));
  } catch (error) {
    return fail(clean(error instanceof Error ? error.message : 'The check could not run.'));
  }
}
