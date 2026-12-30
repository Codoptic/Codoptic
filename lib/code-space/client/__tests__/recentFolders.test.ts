import { describe, expect, it } from 'vitest';
import { folderName, forgetFolder, readRecentFolders, rememberFolder, RECENT_LIMIT, type RecentFolder } from '../recentFolders';

/** A stand-in for localStorage: the same three calls, kept in memory. */
function memoryStore(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => void data.delete(key),
    setItem: (key: string, value: string) => void data.set(key, String(value)),
  } as Storage;
}

describe('recent folders', () => {
  it('puts the folder just opened first, and does not list one folder twice', () => {
    const store = memoryStore();
    rememberFolder('/Users/me/app', 1, store);
    rememberFolder('/Users/me/site', 2, store);
    const list = rememberFolder('/Users/me/app', 3, store);
    expect(list.map((item: RecentFolder) => item.path)).toEqual(['/Users/me/app', '/Users/me/site']);
    expect(list[0]?.openedAt).toBe(3);
  });

  it('keeps only the most recent folders', () => {
    const store = memoryStore();
    for (let index = 0; index < RECENT_LIMIT + 3; index += 1) rememberFolder(`/p/${index}`, index, store);
    const list = readRecentFolders(store);
    expect(list).toHaveLength(RECENT_LIMIT);
    expect(list[0]?.path).toBe(`/p/${RECENT_LIMIT + 2}`);
  });

  it('takes a folder off the list when it no longer exists', () => {
    const store = memoryStore();
    rememberFolder('/gone', 1, store);
    rememberFolder('/kept', 2, store);
    expect(forgetFolder('/gone', store).map((item) => item.path)).toEqual(['/kept']);
    expect(readRecentFolders(store).map((item) => item.path)).toEqual(['/kept']);
  });

  it('reads an empty or damaged store as an empty list, rather than failing', () => {
    expect(readRecentFolders(memoryStore())).toEqual([]);
    expect(readRecentFolders(memoryStore({ 'codoptic:recent-folders': '{not json' }))).toEqual([]);
    expect(readRecentFolders(memoryStore({ 'codoptic:recent-folders': '[{"path":42}]' }))).toEqual([]);
  });

  it('works without any storage, such as a blocked browser, and keeps nothing', () => {
    expect(rememberFolder('/x', 1, undefined)).toEqual([]);
    expect(readRecentFolders(undefined)).toEqual([]);
  });

  it('names a folder by its last part, for both slash styles', () => {
    expect(folderName('/Users/me/my-app/')).toBe('my-app');
    expect(folderName('C:\\work\\site')).toBe('site');
    expect(folderName('/')).toBe('/');
  });
});
