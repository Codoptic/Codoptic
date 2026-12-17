import { promises as fs } from 'node:fs';
import path from 'node:path';
import fg from 'fast-glob';

export const CODE_SPACE_CONTEXT_GLOBS = [
  '**/*.{ts,tsx,js,jsx,json,md,mdx,rst,adoc,css,scss,py,go,rs,java,kt,php,rb,sh,yml,yaml,toml}',
  '!node_modules/**',
  '!.git/**',
  '!dist/**',
  '!build/**',
  '!.next/**',
  '!coverage/**',
  '!__pycache__/**',
];

export function normalizeContextPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/').replace(/\/+$/, '');
}

export function isPathInside(root: string, relativePath: string): boolean {
  const target = path.resolve(root, relativePath);
  return target === root || target.startsWith(`${root}${path.sep}`);
}

export async function listRepositoryFiles(root: string): Promise<string[]> {
  return (
    await fg(CODE_SPACE_CONTEXT_GLOBS, {
      cwd: root,
      onlyFiles: true,
      dot: true,
      absolute: false,
      unique: true,
      // Never index through symlinks: a link to ~/.ssh would surface in search and list_files.
      followSymbolicLinks: false,
    })
  ).map(normalizeContextPath);
}

/**
 * Resolve a workspace-relative path to an absolute path that is inside the workspace
 * after following symlinks. Lexical checks alone let `src/link -> /etc` escape.
 * Returns null when the path escapes or (unless allowMissing) does not exist.
 */
export async function resolveWorkspacePath(
  root: string,
  relativePath: string,
  opts: { allowMissing?: boolean } = {},
): Promise<string | null> {
  const normalized = normalizeContextPath(relativePath);
  if (!isPathInside(root, normalized)) return null;
  const target = path.resolve(root, normalized);
  let realRoot: string;
  try {
    realRoot = await fs.realpath(root);
  } catch {
    return null;
  }
  // Walk up to the deepest existing ancestor, then check its real location.
  let probe = target;
  for (;;) {
    try {
      const real = await fs.realpath(probe);
      const inside = real === realRoot || real.startsWith(`${realRoot}${path.sep}`);
      if (!inside) return null;
      if (probe !== target && !opts.allowMissing) return null;
      return probe === target ? real : path.join(real, path.relative(probe, target));
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) return null;
      probe = parent;
    }
  }
}

/** Secret-bearing files the agent must not read into a model prompt. */
export function isSecretFilePath(relativePath: string): boolean {
  const base = path.posix.basename(normalizeContextPath(relativePath)).toLowerCase();
  if (/^\.env(\..+)?$/.test(base)) return !/\.(example|sample|template|dist)$/.test(base);
  return /^(id_rsa|id_ed25519|id_ecdsa)(\.pub)?$|\.pem$|\.p12$|\.pfx$|^\.npmrc$|^\.netrc$|^credentials(\.json)?$|^secrets?\.(json|ya?ml)$/.test(base);
}

export async function safeReadTextFile(root: string, relativePath: string): Promise<string | null> {
  const normalized = normalizeContextPath(relativePath);
  if (!normalized) return null;
  const resolved = await resolveWorkspacePath(root, normalized);
  if (!resolved) return null;
  try {
    return await fs.readFile(resolved, 'utf8');
  } catch {
    return null;
  }
}

export async function pathExists(root: string, relativePath: string): Promise<boolean> {
  const normalized = normalizeContextPath(relativePath);
  if (!isPathInside(root, normalized)) return false;
  try {
    await fs.access(path.resolve(root, normalized));
    return true;
  } catch {
    return false;
  }
}
