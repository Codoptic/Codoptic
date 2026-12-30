/**
 * Looks at one folder the person named, at its top level only. It never follows a link, never reads inside a file, and
 * leaves hidden files, folders, apps, project folders and cloud placeholders that are not downloaded where they are.
 */
import { lstat, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Scanned, Skipped } from './plan';

const ALIASES: Record<string, string> = { downloads: 'Downloads', desktop: 'Desktop', documents: 'Documents' };
/** Folders Tic never tidies, even inside a person's own folder tree. */
const SYSTEM_ROOTS = ['/System', '/Library', '/Applications', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/cores', '/Users'];

/** The folder the person named, as a full path. Plain names such as Downloads mean the person's own folder. */
export function resolveFolder(input: string, home = os.homedir()): { root: string } | { error: string } {
  const raw = input.trim();
  if (!raw) return { error: 'Say which folder to tidy, such as Downloads.' };
  const alias = ALIASES[raw.toLowerCase()];
  if (alias) return { root: path.join(home, alias) };
  if (raw === '~') return { root: home };
  if (raw.startsWith('~/')) return { root: path.join(home, raw.slice(2)) };
  if (path.isAbsolute(raw)) return { root: path.resolve(raw) };
  return { root: path.resolve(home, raw) };
}

const exists = (file: string) => lstat(file).then(() => true, () => false);

/** Why Tic will not tidy this folder, in the person's words; undefined when it may. */
export async function guardFolder(root: string, home = os.homedir()): Promise<string | undefined> {
  const resolved = path.resolve(root);
  const homeRoot = path.resolve(home);
  if (resolved === '/' || resolved === homeRoot) return 'Tic does not tidy your whole home folder or the top of the disk. Name a folder inside it, such as Downloads.';
  const homeLibrary = path.join(homeRoot, 'Library');
  const inside = (base: string) => resolved === base || resolved.startsWith(`${base}/`);
  if (SYSTEM_ROOTS.some(inside) || inside(homeLibrary)) return 'That is a system folder, so Tic leaves it alone.';
  const underHome = resolved.startsWith(`${homeRoot}/`) ? resolved.slice(homeRoot.length + 1).split('/') : [path.basename(resolved)];
  if (underHome.some((part) => part.startsWith('.'))) return 'That is a hidden folder, so Tic leaves it alone.';
  if (resolved.endsWith('.app')) return 'That is an app, so Tic leaves it alone.';
  const info = await lstat(resolved).catch(() => null);
  if (!info) return 'There is no folder with that name.';
  if (info.isSymbolicLink()) return 'That is a link, so Tic does not follow it.';
  if (!info.isDirectory()) return 'That is a file, not a folder.';
  if (await exists(path.join(resolved, '.git'))) return 'That is a project folder with Git, so Tic leaves it alone.';
  return undefined;
}

/** The plain files at the top of the folder, and what is left alone there with a reason. */
export async function scanFolder(root: string): Promise<{ files: Scanned[]; skipped: Skipped[]; folders: { name: string; path: string }[] }> {
  const files: Scanned[] = [];
  const skipped: Skipped[] = [];
  const folders: { name: string; path: string }[] = [];
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const name = entry.name;
    if (name.startsWith('.')) {
      skipped.push({ name, why: 'Hidden file, left alone.' });
      continue;
    }
    const full = path.join(root, name);
    const info = await lstat(full).catch(() => null);
    if (!info) continue;
    if (info.isSymbolicLink()) {
      skipped.push({ name, why: 'A link, not followed, so left alone.' });
    } else if (info.isDirectory()) {
      if (name.endsWith('.app')) skipped.push({ name, why: 'An app, left alone.' });
      else folders.push({ name, path: full });
    } else if (info.isFile()) {
      // A file that is listed but has no blocks on disk is a cloud placeholder: moving it would download nothing, so it stays.
      if (info.blocks === 0 && info.size > 0) skipped.push({ name, why: 'Not downloaded from iCloud, so left alone.' });
      else files.push({ name, path: full, size: info.size, mtimeMs: info.mtimeMs });
    } else {
      skipped.push({ name, why: 'Not a plain file, left alone.' });
    }
  }
  return { files, skipped, folders };
}
