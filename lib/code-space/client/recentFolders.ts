/**
 * Folders the person opened lately, in this browser only. Stored as one list, newest first.
 * A blocked or full store keeps nothing: the folder dialog still works, it just lists no recent folders.
 */

export interface RecentFolder { path: string; openedAt: number }

export const RECENT_LIMIT = 8;
const KEY = 'codoptic:recent-folders';

/** The browser's own store, or undefined where there is none (for example a blocked store). */
export function browserStore(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** The last part of a folder's path, for a short label. */
export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function isFolder(value: unknown): value is RecentFolder {
  return typeof value === 'object' && value !== null && typeof (value as RecentFolder).path === 'string' && typeof (value as RecentFolder).openedAt === 'number';
}

export function readRecentFolders(store: Storage | undefined): RecentFolder[] {
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter(isFolder).slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

function write(store: Storage | undefined, list: RecentFolder[]): RecentFolder[] {
  if (!store) return [];
  try {
    store.setItem(KEY, JSON.stringify(list));
  } catch {
    // Nothing kept: the list still shows for this visit.
  }
  return list;
}

/** Puts a folder at the top of the list. A folder already there moves up rather than appearing twice. */
export function rememberFolder(path: string, now: number, store: Storage | undefined): RecentFolder[] {
  const rest = readRecentFolders(store).filter((item) => item.path !== path);
  return write(store, [{ path, openedAt: now }, ...rest].slice(0, RECENT_LIMIT));
}

/** Takes a folder off the list, for example one that no longer exists. */
export function forgetFolder(path: string, store: Storage | undefined): RecentFolder[] {
  return write(store, readRecentFolders(store).filter((item) => item.path !== path));
}
