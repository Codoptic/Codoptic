import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { searchFolder } from './store';

/**
 * Search results cached per source. News-like searches (a start date within the last month) live 10 minutes, anything
 * else 6 hours. Both an in-memory map and a folder under the search state folder are capped, so a long-lived install
 * cannot grow without limit.
 */

export const NEWS_TTL_MS = 10 * 60_000;
export const GENERAL_TTL_MS = 6 * 60 * 60_000;
const MAX_MEMORY = 200;
const MAX_DISK = 300;
const NEWS_WINDOW_MS = 31 * 86_400_000;

interface Entry {
  at: number;
  ttl: number;
  value: unknown;
}

const memory = new Map<string, Entry>();
/** The memory layer belongs to one state folder, so two folders never share answers. */
const memKey = (key: string) => `${searchFolder()}\u0000${key}`;

/** A stable key for a set of request options. Values are hashed, so no query text is used as a file name. */
export function cacheKey(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function ttlFor(startDate: string | undefined, now: number = Date.now()): number {
  const start = startDate ? Date.parse(startDate) : Number.NaN;
  return Number.isFinite(start) && now - start <= NEWS_WINDOW_MS ? NEWS_TTL_MS : GENERAL_TTL_MS;
}

const diskPath = (key: string) => path.join(searchFolder(), 'cache', `${key}.json`);

export async function getCached<T>(key: string, now: number = Date.now()): Promise<T | undefined> {
  const hot = memory.get(memKey(key));
  if (hot) {
    if (now - hot.at < hot.ttl) return hot.value as T;
    memory.delete(memKey(key));
  }
  try {
    const entry = JSON.parse(await fs.readFile(diskPath(key), 'utf8')) as Entry;
    if (typeof entry.at !== 'number' || typeof entry.ttl !== 'number' || now - entry.at >= entry.ttl) {
      await fs.rm(diskPath(key), { force: true });
      return undefined;
    }
    remember(key, entry);
    return entry.value as T;
  } catch {
    return undefined;
  }
}

function remember(key: string, entry: Entry): void {
  memory.delete(memKey(key));
  memory.set(memKey(key), entry);
  if (memory.size > MAX_MEMORY) memory.delete(memory.keys().next().value as string);
}

export async function putCached(key: string, value: unknown, ttl: number, now: number = Date.now()): Promise<void> {
  const entry: Entry = { at: now, ttl, value };
  remember(key, entry);
  const folder = path.join(searchFolder(), 'cache');
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFileAtomic(diskPath(key), JSON.stringify(entry), 0o600);
  await pruneDisk(folder);
}

/** Keeps the newest MAX_DISK files; the oldest go first. */
async function pruneDisk(folder: string): Promise<void> {
  const names = (await fs.readdir(folder)).filter((n) => n.endsWith('.json'));
  if (names.length <= MAX_DISK) return;
  const stamped = await Promise.all(names.map(async (n) => ({ n, t: (await fs.stat(path.join(folder, n))).mtimeMs })));
  stamped.sort((a, b) => a.t - b.t);
  for (const old of stamped.slice(0, names.length - MAX_DISK)) await fs.rm(path.join(folder, old.n), { force: true });
}

/** Test hook: forget everything cached in memory. Disk entries live in the state folder a test points at. */
export function resetSearchCache(): void {
  memory.clear();
}
