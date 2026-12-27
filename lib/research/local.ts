import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isPdfPath, readPdf } from '@/lib/code-space/runtime/tools/richRead';
import { isSecretFilePath, normalizeContextPath, resolveWorkspacePath, safeReadTextFile } from '@/lib/code-space/runtime/repoMap';

/**
 * Local documents as research sources: the folders a person or agent names inside the project. Each file goes through the
 * same readers as read_file (secret names refused, binaries skipped, PDFs read here), so nothing new is read from disk.
 */

export interface LocalDoc {
  /** Project-relative path, shown as the source's address. */
  address: string;
  title: string;
  /** Last change, YYYY-MM-DD. */
  date: string | null;
  text: string;
}

export const MAX_LOCAL_FILES = 200;
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'coverage']);
/** A PDF is read for its first pages only. Later pages can be asked for with read_file. */
const PDF_PAGES = '1-20';

export async function readLocalFolders(root: string, folders: string[]): Promise<{ docs: LocalDoc[]; notes: string[] }> {
  const docs: LocalDoc[] = [];
  const notes: string[] = [];
  // Resolved paths are real paths (on macOS /tmp is a link), so names are made relative to the real root.
  const realRoot = await fs.realpath(root).catch(() => root);
  for (const folder of folders) {
    const rel = normalizeContextPath(folder);
    const abs = rel === '' || rel === '.' ? root : await resolveWorkspacePath(root, rel);
    if (!abs) {
      notes.push(`${folder}: not a folder inside the project.`);
      continue;
    }
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat?.isDirectory()) {
      notes.push(`${folder}: not a folder inside the project.`);
      continue;
    }
    const files = await walk(abs);
    for (const file of files) {
      if (docs.length >= MAX_LOCAL_FILES) {
        notes.push(`Stopped at ${MAX_LOCAL_FILES} files.`);
        return { docs, notes };
      }
      const relFile = path.relative(realRoot, file).split(path.sep).join('/');
      if (isSecretFilePath(relFile)) continue;
      const doc = await readOne(root, relFile, file);
      if (doc) docs.push(doc);
    }
  }
  return { docs, notes };
}

async function readOne(root: string, relFile: string, abs: string): Promise<LocalDoc | null> {
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat?.isFile()) return null;
  const date = stat.mtime.toISOString().slice(0, 10);
  const title = path.basename(relFile);
  if (isPdfPath(relFile)) {
    const result = await readPdf(abs, relFile, PDF_PAGES, false).catch(() => null);
    if (!result || result.isError || !result.content.trim()) return null;
    return { address: relFile, title, date, text: result.content };
  }
  const text = await safeReadTextFile(root, relFile);
  if (!text || !text.trim()) return null;
  return { address: relFile, title, date, text };
}

/** Files under a folder, skipping hidden folders, dependency folders and links. */
async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (entry.isFile()) out.push(full);
    if (out.length > MAX_LOCAL_FILES * 4) break;
  }
  return out;
}
