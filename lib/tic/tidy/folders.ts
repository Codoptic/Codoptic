/**
 * Loose subfolders: whether one can move as a whole, a digest of its contents so a change since the plan is seen, and the files
 * inside it that may be reorganised when the person asks for a depth. Reads names, sizes and times only, never contents.
 */
import { createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { groupOf, type Group } from './classify';
import { RECENT_MS, type Scanned, type Skipped } from './plan';

export interface SubtreeEntry {
  /** Path inside the subfolder, with `/`. */
  rel: string;
  size: number;
  mtimeMs: number;
  isFile: boolean;
  isLink: boolean;
  /** A file listed with no blocks on disk, which is an iCloud placeholder not downloaded. */
  placeholder: boolean;
  full: string;
}

export interface Subtree {
  entries: SubtreeEntry[];
  /** Total bytes of the files in it. */
  bytes: number;
  hasGit: boolean;
  digest: string;
}

/** Every entry under a folder, recursively. Links are recorded but never followed. */
export async function walkSubtree(dir: string, rel = ''): Promise<Subtree> {
  const entries: SubtreeEntry[] = [];
  let hasGit = false;
  const visit = async (current: string, prefix: string): Promise<void> => {
    for (const item of await readdir(current, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(current, item.name);
      const relative = prefix ? `${prefix}/${item.name}` : item.name;
      const info = await lstat(full).catch(() => null);
      if (!info) continue;
      if (item.name === '.git') hasGit = true;
      if (info.isSymbolicLink()) {
        entries.push({ rel: relative, size: 0, mtimeMs: info.mtimeMs, isFile: false, isLink: true, placeholder: false, full });
      } else if (info.isDirectory()) {
        entries.push({ rel: relative, size: 0, mtimeMs: info.mtimeMs, isFile: false, isLink: false, placeholder: false, full });
        await visit(full, relative);
      } else if (info.isFile()) {
        entries.push({ rel: relative, size: info.size, mtimeMs: info.mtimeMs, isFile: true, isLink: false, placeholder: info.blocks === 0 && info.size > 0, full });
      }
    }
  };
  await visit(path.join(dir, rel), rel);
  const bytes = entries.reduce((sum, entry) => sum + entry.size, 0);
  const digest = createHash('sha256')
    .update(entries.map((entry) => `${entry.rel}\t${entry.isFile ? 'f' : entry.isLink ? 'l' : 'd'}\t${entry.size}\t${entry.mtimeMs}`).sort().join('\n'))
    .digest('hex');
  return { entries, bytes, hasGit, digest };
}

export type FolderVerdict = { group: Group } | { why: string };

/** Whether a whole subfolder fits one group. Mixed, linked, placeholder, empty and recently changed folders are left alone. */
export function folderVerdict(sub: Subtree, now: number): FolderVerdict {
  if (sub.hasGit) return { why: 'A project folder with Git inside, left alone.' };
  if (sub.entries.some((entry) => entry.isLink)) return { why: 'Holds a link, so left alone.' };
  const files = sub.entries.filter((entry) => entry.isFile);
  if (files.length === 0) return { why: 'Empty folder, left as it is.' };
  if (files.some((entry) => entry.placeholder)) return { why: 'Holds files not downloaded from iCloud, so left alone.' };
  if (files.some((entry) => now - entry.mtimeMs < RECENT_MS)) return { why: 'Changed in the last minute, so left for now.' };
  const groups = new Set<Group | undefined>(files.map((entry) => groupOf(path.basename(entry.rel))));
  if (groups.has(undefined)) return { why: 'Holds kinds of file Tic does not sort yet, so left alone.' };
  if (groups.size > 1) return { why: 'Mixed contents, left as it is. Ask for a tidy inside it to sort its files.' };
  return { group: [...groups][0] as Group };
}

/**
 * The files inside a subfolder that the person asked to reorganise, down to `levels` folders deep. Each comes back with the
 * folder it lives in, so it is sorted inside that folder and not moved out of it.
 */
export async function nestedFiles(dir: string, prefix: string, levels: number, skipped: Skipped[]): Promise<Scanned[]> {
  const out: Scanned[] = [];
  if (levels < 1) return out;
  for (const item of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, item.name);
    const relative = `${prefix}/${item.name}`;
    if (item.name.startsWith('.')) {
      skipped.push({ name: relative, why: 'Hidden file, left alone.' });
      continue;
    }
    const info = await lstat(full).catch(() => null);
    if (!info || info.isSymbolicLink()) {
      if (info) skipped.push({ name: relative, why: 'A link, not followed, so left alone.' });
    } else if (info.isDirectory()) {
      if (levels > 1) out.push(...(await nestedFiles(full, relative, levels - 1, skipped)));
    } else if (info.isFile()) {
      if (info.blocks === 0 && info.size > 0) skipped.push({ name: relative, why: 'Not downloaded from iCloud, so left alone.' });
      else out.push({ name: item.name, path: full, size: info.size, mtimeMs: info.mtimeMs, folder: prefix });
    }
  }
  return out;
}
