import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import type { FolderView } from './types';

/**
 * The Mac's folders, for choosing where a session works. Names only, inside the person's own home folder: hidden folders, the
 * Library and the places no project may be (pathGuard) are never listed, and a link is never followed.
 */

const run = promisify(execFile);
const MOST = 500;
const FOUND = 40;
/** A search looks this deep and this long at most, so a full disk cannot hold the phone up. */
const DEEP = 6;
const SEARCH_MS = 2_500;
/** Never a place for a project of one's own, and very large. */
const SKIPPED = new Set(['node_modules', 'Library', 'vendor', 'venv', '__pycache__']);
/** Folders macOS shows as one file. */
const PACKAGE = /\.(app|bundle|framework|photoslibrary|musiclibrary|tvlibrary|xcodeproj|xcworkspace)$/i;

const home = () => fs.realpath(os.homedir());
const relative = z.string().max(1_000);
export const FolderAction = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('open'), requestId: z.string().min(8).max(64), path: relative.min(1) }),
  z.strictObject({ do: z.literal('create'), requestId: z.string().min(8).max(64), path: relative, name: z.string().trim().min(1).max(100) }),
]);

export class FolderProblem extends Error {}

/** The real folder a path below home names. Refuses anything that is not a plain folder inside it. */
export async function insideHome(below: string): Promise<{ root: string; full: string }> {
  const root = await home();
  const full = path.resolve(root, below);
  if (path.isAbsolute(below) || (full !== root && !full.startsWith(root + path.sep))) throw new FolderProblem('That folder is outside your home folder.');
  const real = await fs.realpath(full).catch(() => null);
  if (!real) throw new FolderProblem('That folder is not there any more.');
  if (real !== full) throw new FolderProblem('That is a link to another folder. Open the folder itself.');
  if (full !== root && path.relative(root, full).split(path.sep).some(hidden)) throw new FolderProblem('That folder cannot be used for a project.');
  if (full !== root && !guardPath(full).ok) throw new FolderProblem('That folder cannot be used for a project.');
  if (!(await fs.stat(full)).isDirectory()) throw new FolderProblem('That is not a folder.');
  return { root, full };
}

const hidden = (name: string) => name.startsWith('.') || SKIPPED.has(name) || PACKAGE.test(name);
const isRepo = (folder: string) => fs.access(path.join(folder, '.git')).then(() => true, () => false);

async function read(folder: string): Promise<string[]> {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory() && !hidden(entry.name)).map((entry) => entry.name);
}

export async function listFolders(below: string): Promise<{ path: string; folders: FolderView[]; more: boolean }> {
  const { root, full } = await insideHome(below);
  const names = await read(full).catch((error: NodeJS.ErrnoException) => {
    throw new FolderProblem(error.code === 'EPERM' || error.code === 'EACCES' ? 'macOS does not let Codoptic read this folder. Allow it at your Mac, in System Settings, Privacy & Security, Files and Folders.' : 'That folder could not be read.');
  });
  names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));
  const shown = names.filter((name) => guardPath(path.join(full, name)).ok).slice(0, MOST);
  const repos = await Promise.all(shown.map((name) => isRepo(path.join(full, name))));
  const at = path.relative(root, full);
  return { path: at, folders: shown.map((name, index) => ({ name, path: path.join(at, name), repo: repos[index]! })), more: names.length > MOST };
}

/** Folders whose name holds the words, nearest first. A repository is a result, and nothing is searched inside it. */
export async function findFolders(words: string): Promise<{ path: string; folders: FolderView[]; more: boolean }> {
  const root = await home();
  const wanted = words.trim().toLowerCase();
  const until = Date.now() + SEARCH_MS;
  const folders: FolderView[] = [];
  let level = [''];
  let more = false;
  for (let depth = 0; depth < DEEP && level.length && folders.length < FOUND; depth += 1) {
    const next: string[] = [];
    for (let at = 0; at < level.length; at += 32) {
      if (Date.now() > until) { more = true; break; }
      const found = await Promise.all(level.slice(at, at + 32).map(async (below) => {
        const names = await read(path.join(root, below)).catch(() => []);
        return Promise.all(names.map(async (name) => ({ name, path: path.join(below, name), repo: await isRepo(path.join(root, below, name)) })));
      }));
      for (const folder of found.flat()) {
        if (!guardPath(path.join(root, folder.path)).ok) continue;
        if (folder.name.toLowerCase().includes(wanted)) folders.push(folder);
        if (!folder.repo) next.push(folder.path);
      }
    }
    if (more) break;
    level = next;
  }
  folders.sort((a, b) => Number(b.repo) - Number(a.repo));
  return { path: '', folders: folders.slice(0, FOUND), more: more || folders.length > FOUND };
}

/** Makes an empty project: a new folder with its own git history, so changes can be reviewed and undone from the first one. */
export async function createFolder(below: string, name: string): Promise<string> {
  const { full } = await insideHome(below);
  if (/[/\\:\0]/.test(name) || hidden(name)) throw new FolderProblem('Choose a name without / or :, that does not start with a dot.');
  const made = path.join(full, name);
  if (!guardPath(made).ok) throw new FolderProblem('A project cannot be made here. Choose a folder first, such as Documents.');
  try {
    await fs.mkdir(made);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new FolderProblem(code === 'EEXIST' ? `There is already a folder called ${name} here.` : code === 'EPERM' || code === 'EACCES' ? 'macOS does not let Codoptic write in this folder.' : 'The folder could not be made.');
  }
  // Without git installed the folder still works, only without history.
  await run('git', ['init', '-q'], { cwd: made }).catch(() => undefined);
  return made;
}
