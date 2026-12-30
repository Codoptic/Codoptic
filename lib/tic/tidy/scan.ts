/**
 * Looks at one folder the person named, at its top level only. It never follows a link, never reads inside a file, and
 * leaves hidden files, folders, apps, project folders and cloud placeholders that are not downloaded where they are.
 */
import { lstat, readdir, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Scanned, Skipped } from './plan';

const ALIASES: Record<string, string> = { downloads: 'Downloads', desktop: 'Desktop', documents: 'Documents' };
/** Folders Tic never tidies, even inside a person's own folder tree. */
const SYSTEM_ROOTS = ['/system', '/library', '/applications', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/cores'];
/** Folders macOS treats as one item (apps, photo libraries, projects in apps): never opened, moved or sorted inside. */
export const PACKAGE_EXT = /\.(app|photoslibrary|photolibrary|band|fcpbundle|imovielibrary|musiclibrary|tvlibrary|logicx|pages|numbers|key|framework|bundle|xcodeproj|xcworkspace|playground|lrdata|lrcat|rtfd|sparseimage|dmg|pkg)$/i;
/** Files that mark a folder as a project: a folder with one of these is left alone unless the person names it again. */
export const PROJECT_FILES = ['package.json', 'pyproject.toml', 'setup.py', 'Cargo.toml', 'go.mod', 'Gemfile', 'pom.xml', 'build.gradle', 'Makefile', 'Package.swift', 'requirements.txt', 'composer.json', 'tsconfig.json', 'Podfile', 'CMakeLists.txt', 'Dockerfile'];
export interface GuardOptions {
  /** The person named this folder again after being told it holds project files. */
  projectConfirmed?: boolean;
}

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

/** Why Tic will not tidy this folder, in the person's words; undefined when it may. Works on the real path, so links and letter case do not get past it. */
export async function guardFolder(root: string, home = os.homedir(), options: GuardOptions = {}): Promise<string | undefined> {
  const lexical = path.resolve(root);
  const info = await lstat(lexical).catch(() => null);
  if (!info) return 'There is no folder with that name.';
  if (info.isSymbolicLink()) return 'That is a link, so Tic does not follow it.';
  if (!info.isDirectory()) return 'That is a file, not a folder.';
  const resolved = (await realpath(lexical).catch(() => lexical)).replace(/\/+$/, '') || '/';
  const homeReal = (await realpath(path.resolve(home)).catch(() => path.resolve(home))).replace(/\/+$/, '');
  const low = resolved.toLowerCase();
  const homeLow = homeReal.toLowerCase();
  if (resolved === '/' || low === homeLow) return 'Tic does not tidy your whole home folder or the top of the disk. Name a folder inside it, such as Downloads.';
  const inside = (base: string) => low === base || low.startsWith(`${base}/`);
  // Another person's home folder is left alone too; the person's own home is only ever tidied below it.
  const otherHome = low.startsWith('/users/') && !low.startsWith(`${homeLow}/`);
  if (SYSTEM_ROOTS.some(inside) || inside(`${homeLow}/library`) || otherHome) return 'That is a system folder, so Tic leaves it alone.';
  if (low.startsWith(`${homeLow}/`)) {
    const parts = resolved.slice(homeReal.length + 1).split('/');
    if (parts.some((part) => part.startsWith('.'))) return 'That is a hidden folder, so Tic leaves it alone.';
  }
  if (PACKAGE_EXT.test(path.basename(resolved))) return 'That is an app or a library package, so Tic leaves it alone.';
  // A folder inside a Git project is left alone, however deep the project's own .git is above it.
  for (let dir = resolved; ; dir = path.dirname(dir)) {
    if (await exists(path.join(dir, '.git'))) return 'That is inside a project with Git, so Tic leaves it alone.';
    if (dir === path.dirname(dir)) break;
  }
  if (!options.projectConfirmed) {
    for (const file of PROJECT_FILES) {
      if (await exists(path.join(resolved, file))) return `That folder holds project files (${file}), so Tic leaves it alone. If you still want it tidied, say so and name the folder again.`;
    }
  }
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
      if (PACKAGE_EXT.test(name)) skipped.push({ name, why: 'An app or a library package, left alone.' });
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
