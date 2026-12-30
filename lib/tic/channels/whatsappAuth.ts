/**
 * The WhatsApp linked-device credentials, kept under the Codoptic state folder (CODOPTIC_STATE_DIR, default ~/.codoptic). The
 * folder is 0700 and every file in it is 0600. Nothing here ever reaches a log, a status or a phone.
 */
import { chmod, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';

const CREDS = 'creds.json';
const KEY_FILE = /^([a-z-]+)--([A-Za-z0-9_-]+)\.json$/;

/** A byte array as it may sit in JSON: the library's own tag, holding base64 here or numbers from `Buffer.toJSON`. */
function taggedBytes(item: unknown): Buffer | null {
  if (!item || typeof item !== 'object' || (item as { type?: unknown }).type !== 'Buffer') return null;
  const data = (item as { data?: unknown }).data;
  if (typeof data === 'string') return Buffer.from(data, 'base64');
  return Array.isArray(data) ? Buffer.from(data as number[]) : null;
}

/** Stored as the library's own JSON, where a byte array is written as base64 with a type tag, and read back as bytes. */
export function encodeCredentials(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    // A Buffer arrives here already turned into numbers by its own toJSON; a plain Uint8Array arrives as it is.
    const bytes = item instanceof Uint8Array ? Buffer.from(item) : taggedBytes(item);
    return bytes ? { type: 'Buffer', data: bytes.toString('base64') } : item;
  });
}

export function decodeCredentials<T>(text: string): T {
  return JSON.parse(text, (_key, item: unknown) => taggedBytes(item) ?? item) as T;
}

/** The folder the linked device lives in. Read when used, so a test can point the state folder elsewhere. */
export function whatsAppFolder(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'whatsapp');
}

async function ensureFolder(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The saved credentials, or null when this Mac has never been linked (or was unlinked). */
export async function loadCredentials<T = Record<string, unknown>>(dir: string): Promise<T | null> {
  const text = await readText(path.join(dir, CREDS));
  return text === null ? null : decodeCredentials<T>(text);
}

export async function saveCredentials(dir: string, creds: unknown): Promise<void> {
  await ensureFolder(dir);
  await writeFileAtomic(path.join(dir, CREDS), `${encodeCredentials(creds)}\n`, 0o600);
}

/** A file per key, named by its type and its id in base64url, so no id can clash with another or escape the folder. */
const keyFile = (dir: string, type: string, id: string) => path.join(dir, `${type}--${Buffer.from(id).toString('base64url')}.json`);

/** The signal key store the library reads and writes its session keys through. A null value deletes the key. */
export function keyStore(dir: string) {
  return {
    async get(type: string, ids: string[]): Promise<Record<string, unknown>> {
      const out: Record<string, unknown> = {};
      await Promise.all(ids.map(async (id) => {
        const text = await readText(keyFile(dir, type, id));
        if (text !== null) out[id] = decodeCredentials(text);
      }));
      return out;
    },
    async set(data: Record<string, Record<string, unknown> | null | undefined>): Promise<void> {
      await ensureFolder(dir);
      const writes: Promise<void>[] = [];
      for (const [type, entries] of Object.entries(data)) {
        for (const [id, value] of Object.entries(entries ?? {})) {
          const file = keyFile(dir, type, id);
          writes.push(value === null || value === undefined
            ? rm(file, { force: true })
            : writeFileAtomic(file, encodeCredentials(value), 0o600));
        }
      }
      await Promise.all(writes);
    },
  };
}

/** Removes every saved credential and key for this linked device. */
export async function wipeCredentials(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

/** True when the folder holds only files this module writes (used by tests to check the permissions). */
export async function credentialFiles(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [] as string[])).filter((name) => name === CREDS || KEY_FILE.test(name));
}
