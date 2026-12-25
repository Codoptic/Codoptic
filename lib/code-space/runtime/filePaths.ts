import { promises as fs } from 'node:fs';
import path from 'node:path';
import { normalizeIgnoredFolders } from '@/lib/agent/repo/repoScanner';
import { defaultRepoPath, guardPath } from '@/lib/security/pathGuard';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.avif', '.ico']);

export function resolveCodeSpaceChild(
  rootPath: string,
  relativePath = '',
  opts: { allowRoot?: boolean } = {},
): { ok: true; root: string; child: string; rel: string } | { ok: false; error: string } {
  if (relativePath.includes('\0')) return { ok: false, error: 'Invalid file path' };
  const rootGuard = guardPath(rootPath || defaultRepoPath());
  if (!rootGuard.ok) return { ok: false, error: rootGuard.reason ?? 'Invalid root path' };
  const [normalized = ''] = normalizeIgnoredFolders([relativePath]);
  if (relativePath && !normalized) return { ok: false, error: 'Invalid file path' };
  const child = path.resolve(rootGuard.resolved, normalized || '.');
  if (child !== rootGuard.resolved && !child.startsWith(`${rootGuard.resolved}${path.sep}`)) {
    return { ok: false, error: 'File path escapes project root' };
  }
  // Root Cause vs Logic: "src/.." and "./." survived segment normalisation and resolved to the
  // project root, so delete/rename could remove or move the whole project. Mutating callers pass
  // allowRoot:false, and `rel` is always derived from the resolved path, never the raw input.
  if (opts.allowRoot === false && child === rootGuard.resolved) {
    return { ok: false, error: 'This action cannot target the project root.' };
  }
  const rel = path.relative(rootGuard.resolved, child).split(path.sep).join('/');
  return { ok: true, root: rootGuard.resolved, child, rel };
}

/**
 * Symlink-aware containment: the real location of `child` (or of its deepest existing
 * ancestor) must stay inside the real root. Use before any write, delete or rename.
 */
export async function isRealPathInside(root: string, child: string): Promise<boolean> {
  return (await realPathWithin(root, child)) !== null;
}

/** Where `child` really is, as a path under the real root, or null when that is outside it. A link to .git is seen as .git. */
export async function realPathWithin(root: string, child: string): Promise<string | null> {
  let realRoot: string;
  try {
    realRoot = await fs.realpath(root);
  } catch {
    return null;
  }
  let probe = child;
  for (;;) {
    try {
      const real = await fs.realpath(probe);
      if (real !== realRoot && !real.startsWith(`${realRoot}${path.sep}`)) return null;
      return path.relative(realRoot, path.join(real, path.relative(probe, child))).split(path.sep).join('/');
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) return null;
      probe = parent;
    }
  }
}

export function isCodeSpaceImagePath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

export function getCodeSpaceImageContentType(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.bmp':
      return 'image/bmp';
    case '.svg':
      return 'image/svg+xml';
    case '.avif':
      return 'image/avif';
    case '.ico':
      return 'image/x-icon';
    default:
      return null;
  }
}
