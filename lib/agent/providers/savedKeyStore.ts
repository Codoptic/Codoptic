import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

/**
 * Reading the keys saved from Settings. Apart from savedKeys.ts because the key pool and the credential lookup read them,
 * and savedKeys.ts itself needs both of those.
 */

export const KEY = /^\S{8,500}$/;
export const StoreSchema = z.record(z.string(), z.string().regex(KEY)).default({});

export function savedKeysFile(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'providers', 'keys.json');
}

/** The saved keys, or none when the file is missing or not readable. Synchronous: the key is looked up while a request is being built. */
export function readStore(): Record<string, string> {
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
