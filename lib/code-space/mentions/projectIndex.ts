import fg from 'fast-glob';
import { pickerIgnoreGlobs } from './ignorePolicy';

// The project-wide file list behind the @ mention picker and the phone's file search. It is refreshed on demand and cached for a
// short time, because a scan of a large repository is too slow to repeat on every keystroke.

export interface ProjectFileListEntry { path: string; size: number; mtime: number }
export interface ProjectFileList { rootPath: string; generatedAt: number; files: ProjectFileListEntry[]; truncated: boolean }

const SCAN_CAP = 20_000;
const CACHE_TTL_MS = 10_000;
const cache: Map<string, { generatedAt: number; payload: ProjectFileList }> =
  ((globalThis as Record<string, unknown>).__mentionIndexCache as
    | Map<string, { generatedAt: number; payload: ProjectFileList }>
    | undefined) ?? new Map();
(globalThis as Record<string, unknown>).__mentionIndexCache = cache;

async function scanProject(rootPath: string): Promise<ProjectFileList> {
  const ignore = pickerIgnoreGlobs();
  const matches = await fg(['**/*'], {
    cwd: rootPath,
    onlyFiles: true,
    dot: true,
    absolute: false,
    unique: true,
    followSymbolicLinks: false,
    ignore,
    suppressErrors: true,
    stats: true,
  });

  const files: ProjectFileListEntry[] = [];
  for (const entry of matches) {
    if (files.length >= SCAN_CAP) break;
    const stats = entry.stats;
    files.push({
      path: entry.path.replace(/\\/g, '/'),
      size: stats?.size ?? 0,
      mtime: stats?.mtimeMs ?? 0,
    });
  }

  return { rootPath, generatedAt: Date.now(), files, truncated: matches.length >= SCAN_CAP };
}

/** Every file of the project the picker may offer, from a cache of a few seconds unless `refresh` is set. The root must already be checked. */
export async function projectFileList(rootPath: string, opts: { refresh?: boolean } = {}): Promise<ProjectFileList> {
  const cached = cache.get(rootPath);
  if (!opts.refresh && cached && Date.now() - cached.generatedAt < CACHE_TTL_MS) return cached.payload;
  const payload = await scanProject(rootPath);
  cache.set(rootPath, { generatedAt: payload.generatedAt, payload });
  return payload;
}

/** Drops the cached list, after a change the picker should see at once. */
export function forgetProjectFileList(rootPath: string): void {
  cache.delete(rootPath);
}
