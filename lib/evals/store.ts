import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '../code-space/runtime/atomicWrite';
import { withFileLock } from '../code-space/runtime/fileLock';
import type { RepeatRecord } from './repeats';

/**
 * Results of repeated runs, one file per item (an agent, a skill, a prompt), in the Codoptic state folder. Every change is made
 * under a lock and written atomically, so two windows cannot lose each other's runs and a full disk leaves no half file.
 * The file is mode 0600: it holds example text and model output. Shared with the improve-by-number loop.
 */
export interface StoredVersion {
  /** The full fingerprint of the text (see fingerprint.ts). */
  fingerprint: string;
  /** The text the version ran on. Kept so a comparison can be shown again later. */
  text: string;
  label: string;
  savedAt: number;
}

export interface EvalStore {
  version: 1;
  itemId: string;
  versions: Record<string, StoredVersion>;
  records: RepeatRecord[];
  /** How many looks (a first run, then each "Run 5 more") a comparison of two fingerprints has had. Keyed `baseline:candidate`. */
  looks?: Record<string, number>;
}

const root = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'evals');
export const storeFile = (itemId: string) => path.join(root(), `${createHash('sha256').update(`evals:${itemId}`).digest('hex').slice(0, 32)}.json`);

const emptyStore = (itemId: string): EvalStore => ({ version: 1, itemId, versions: {}, records: [] });

export async function loadStore(itemId: string): Promise<EvalStore> {
  try {
    const parsed = JSON.parse(await fs.readFile(storeFile(itemId), 'utf8')) as EvalStore;
    if (parsed?.version === 1 && parsed.itemId === itemId && Array.isArray(parsed.records) && parsed.versions) return parsed;
  } catch {
    // Not there yet, or damaged: an empty store is used, and the damaged file is replaced on the next save.
  }
  return emptyStore(itemId);
}

/** Applies a change under the item's lock and writes the file only if something changed. */
export async function changeStore<T>(itemId: string, change: (store: EvalStore) => T | Promise<T>): Promise<T> {
  await fs.mkdir(root(), { recursive: true, mode: 0o700 });
  const file = storeFile(itemId);
  return withFileLock(file, async () => {
    const store = await loadStore(itemId);
    const before = JSON.stringify(store);
    const result = await change(store);
    if (JSON.stringify(store) !== before) await writeFileAtomic(file, JSON.stringify(store), 0o600);
    return result;
  });
}

/** Keeps a version by its fingerprint. A version already kept is never overwritten. */
export async function keepVersion(itemId: string, version: Omit<StoredVersion, 'savedAt'>, now = Date.now()): Promise<void> {
  await changeStore(itemId, (store) => {
    if (!store.versions[version.fingerprint]) store.versions[version.fingerprint] = { ...version, savedAt: now };
  });
}
