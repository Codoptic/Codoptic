import { createReadStream, promises as fs, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import fg from 'fast-glob';
import { ownCopyOf, stateFolderRoots } from './stateFolders';

export const CODE_SPACE_CONTEXT_GLOBS = [
  '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,json,jsonc,md,mdx,rst,adoc,txt,css,scss,sass,less,html,htm,vue,svelte,astro,py,pyi,go,rs,java,kt,kts,scala,swift,c,h,cc,cpp,hpp,cs,php,rb,sh,bash,zsh,sql,graphql,gql,proto,prisma,yml,yaml,toml,ini,cfg,xml,gradle,tf,dockerfile,dart,lua,ex,exs,erl,hrl,hs,lhs,ml,mli,clj,cljs,cljc,edn,r,R,jl,zig,nim,v,sv,groovy,pl,pm,ps1,psm1,bat,cmd,cu,cuh,cxx,hxx,hh,m,mm,fs,fsx,fsi,vb,sol}',
  '**/{Dockerfile,Makefile,Procfile,Gemfile,Rakefile,.env.example,.env.sample}',
  // "**/" so nested folders in monorepos are excluded too, not only the root one.
  '!**/node_modules/**',
  '!**/.git/**',
  '!**/dist/**',
  '!**/build/**',
  '!**/.next/**',
  '!**/coverage/**',
  '!**/__pycache__/**',
  '!**/.venv/**',
  '!**/venv/**',
  '!**/target/**',
  '!**/.turbo/**',
  '!**/.codoptic-cache/**',
];

/** Largest file the agent tools will load into memory. */
export const MAX_TEXT_FILE_BYTES = 4 * 1024 * 1024;

export function normalizeContextPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/').replace(/\/+$/, '');
}

export function isPathInside(root: string, relativePath: string): boolean {
  const target = path.resolve(root, relativePath);
  return target === root || target.startsWith(`${root}${path.sep}`);
}

/** Where a tool path sits: the project, or a folder the person added with /add-dir. */
export interface ToolFilePlace {
  root: string;
  relative: string;
  /** Ledger and read-set key. Project files stay relative; an added folder uses the absolute path. */
  key: string;
}

/**
 * Resolve a tool path against the project and any folders the person added. A relative path stays in the project.
 * An absolute path is accepted when it sits in the project or in an added folder. Anything else is refused.
 */
export function locateToolFile(root: string, extraDirs: readonly string[] | undefined, raw: string): ToolFilePlace | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (path.isAbsolute(trimmed)) {
    const resolved = realOf(trimmed);
    if (closedState(resolved, [root, ...(extraDirs ?? [])])) return null;
    const project = realOf(root);
    if (resolved === project || resolved.startsWith(`${project}${path.sep}`)) {
      const relative = path.relative(project, resolved).split(path.sep).join('/');
      return { root: project, relative, key: relative };
    }
    for (const dir of extraDirs ?? []) {
      const base = realOf(dir);
      if (resolved === base || resolved.startsWith(`${base}${path.sep}`)) {
        const relative = path.relative(base, resolved).split(path.sep).join('/');
        return { root: base, relative, key: path.join(base, relative) };
      }
    }
    return null;
  }
  const relative = normalizeContextPath(trimmed);
  if (!relative || !isPathInside(root, relative)) return null;
  // A state folder inside the project is still Codoptic's own: a relative path into it is refused too.
  if (closedState(realOf(path.resolve(root, relative)), [root])) return null;
  return { root: path.resolve(root), relative, key: relative };
}

/** True when a resolved path is inside Codoptic's state folder (the default or CODOPTIC_STATE_DIR), and not in the run's own copy there. */
function closedState(resolved: string, workFolders: readonly string[]): boolean {
  const within = (base: string) => resolved === base || resolved.startsWith(`${base}${path.sep}`);
  if (!stateFolderRoots().some((dir) => within(realOf(dir)))) return false;
  return !workFolders.some((dir) => {
    const copy = ownCopyOf(dir);
    return copy !== null && within(copy);
  });
}

function realOf(target: string): string {
  let probe = path.resolve(target);
  const missing: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(probe);
      return missing.length ? path.join(real, ...missing.reverse()) : real;
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) return path.resolve(target);
      missing.push(path.basename(probe));
      probe = parent;
    }
  }
}

/** Keep an absolute extra-folder key; otherwise the usual project-relative form. */
export function keepFileKey(filePath: string): string {
  const trimmed = filePath.trim();
  return path.isAbsolute(trimmed) ? realOf(trimmed) : normalizeContextPath(trimmed);
}

/** Disk place of a key already produced by locateToolFile. */
export function diskPlaceOf(root: string, extraDirs: readonly string[] | undefined, key: string): ToolFilePlace | null {
  return locateToolFile(root, extraDirs, key);
}

const FILE_LIST_TTL_MS = 2_000;
const fileListCache = new Map<string, { at: number; files: Promise<string[]> }>();
const allFileListCache = new Map<string, { at: number; files: Promise<string[]> }>();

/** The same ignore rules as the context list, without its file-type filter: every file the project has that is not ignored. */
const EVERY_FILE_GLOBS = ['**/*', ...CODE_SPACE_CONTEXT_GLOBS.filter((pattern) => pattern.startsWith('!'))];

/** Forget the cached file list for a workspace; call after anything that can add or remove files. */
export function invalidateRepositoryFileCache(root?: string): void {
  if (root) {
    fileListCache.delete(root);
    allFileListCache.delete(root);
  } else {
    fileListCache.clear();
    allFileListCache.clear();
  }
}

/**
 * Every file that is not ignored or secret, of any type. `glob` uses it, because a pattern the person names (`**\/*.svg`) should
 * reach any file, as Claude Code's Glob does. The context list above stays the default for the repo map, ranking and the index.
 */
/** Every project file that is not ignored, listed now: no cache read or write. For a check that must see a file written a moment ago. */
export async function listAllProjectFilesFresh(root: string): Promise<string[]> {
  return walkRepositoryFiles(root, EVERY_FILE_GLOBS);
}

export async function listAllProjectFiles(root: string): Promise<string[]> {
  const cached = allFileListCache.get(root);
  if (cached && Date.now() - cached.at < FILE_LIST_TTL_MS) return [...(await cached.files)];
  const files = walkRepositoryFiles(root, EVERY_FILE_GLOBS);
  allFileListCache.set(root, { at: Date.now(), files });
  files.catch(() => {
    if (allFileListCache.get(root)?.files === files) allFileListCache.delete(root);
  });
  return [...(await files)];
}

/**
 * Every file the agent may see. The tree walk is the expensive part on a large repository and one turn asks
 * for it several times (search, glob, repo map, context), so concurrent and back-to-back calls share one walk
 * for a couple of seconds. The executor invalidates it after any tool that is not read-only.
 */
export async function listRepositoryFiles(root: string): Promise<string[]> {
  const cached = fileListCache.get(root);
  if (cached && Date.now() - cached.at < FILE_LIST_TTL_MS) return [...(await cached.files)];
  const files = walkRepositoryFiles(root, CODE_SPACE_CONTEXT_GLOBS);
  fileListCache.set(root, { at: Date.now(), files });
  // A failed walk must not be remembered.
  files.catch(() => {
    if (fileListCache.get(root)?.files === files) fileListCache.delete(root);
  });
  return [...(await files)];
}

/**
 * Files git ignores under root, as a filter, or null when git cannot say (no repository, git missing,
 * or root is itself an ignored folder of an outer repository, where every file would look ignored).
 */
async function gitVisibleFiles(root: string): Promise<Set<string> | null> {
  const { execFile } = await import('node:child_process');
  const git = (args: string[]) =>
    new Promise<{ code: number; stdout: string }>((resolve) => {
      execFile('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024, timeout: 10_000 }, (error, stdout) => {
        const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : -1) : 0;
        resolve({ code, stdout: String(stdout ?? '') });
      });
    });
  const inside = await git(['rev-parse', '--is-inside-work-tree']);
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') return null;
  if ((await git(['check-ignore', '-q', '.'])).code === 0) return null;
  const listed = await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (listed.code !== 0) return null;
  return new Set(listed.stdout.split('\0').filter(Boolean).map(normalizeContextPath));
}

async function walkRepositoryFiles(root: string, patterns: string[]): Promise<string[]> {
  // As ripgrep does, a gitignored file (build output, generated code) is not part of the project the
  // agent searches, globs or lists; before this only a fixed folder list was skipped.
  const [visible, walked] = await Promise.all([
    gitVisibleFiles(root).catch(() => null),
    fg(patterns, {
      cwd: root,
      onlyFiles: true,
      dot: true,
      absolute: false,
      unique: true,
      // Never index through symlinks: a link to ~/.ssh would surface in search and list_files.
      followSymbolicLinks: false,
    }),
  ]);
  return walked
    .map(normalizeContextPath)
    .filter((file) => !visible || visible.has(file))
    // Secret files never enter the index, so ranking, the repo map and glob cannot surface or read them.
    .filter((file) => !isSecretFilePath(file));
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
  const full = normalizeContextPath(relativePath);
  const base = path.posix.basename(full).toLowerCase();
  if (/^\.env(\..+)?$/.test(base)) return !/\.(example|sample|template|dist)$/.test(base);
  if (/(^|\/)\.codoptic-cache\//i.test(full)) return true;
  // Credential stores kept in the project: git config can hold remote URLs with embedded tokens.
  // mcp.json holds server launch commands and the API keys the setup template puts in them (audit MCP-2).
  if (/(^|\/)\.(git|ssh|aws|gnupg)(\/|$)/i.test(full)) return true;
  if (/(^|\/)(\.docker\/config\.json|gh\/hosts\.yml)$/i.test(full)) return true;
  return /^\.git-credentials$|\.tfvars(\.json)?$|^(id_rsa|id_ed25519|id_ecdsa)(\.pub)?$|\.pem$|\.p12$|\.pfx$|\.key$|\.keystore$|\.jks$|^\.npmrc$|^\.netrc$|^\.pgpass$|^\.htpasswd$|^\.pypirc$|^kubeconfig$|^api-token$|^\.?mcp\.json$|^credentials(\.(json|ya?ml|toml|ini|xml))?$|^secrets?([._-].*)?\.(json|ya?ml|toml|env)$|^service[-_]account.*\.json$/.test(base);
}

/**
 * A file whose real location is a secret, even when its own name is not (notes.txt -> .env). The
 * name check alone let a symlink hand the model a secret.
 */
export async function resolvesToSecret(root: string, relativePath: string): Promise<boolean> {
  try {
    const realRoot = await fs.realpath(root);
    const real = await fs.realpath(path.join(root, normalizeContextPath(relativePath)));
    const inside = real === realRoot || real.startsWith(`${realRoot}${path.sep}`);
    return isSecretFilePath(inside ? path.relative(realRoot, real).split(path.sep).join('/') : real);
  } catch {
    return false;
  }
}

export async function safeReadTextFile(root: string, relativePath: string, extraDirs?: readonly string[]): Promise<string | null> {
  const place = extraDirs?.length || path.isAbsolute(relativePath.trim())
    ? locateToolFile(root, extraDirs, relativePath)
    : (() => {
      const normalized = normalizeContextPath(relativePath);
      return normalized ? { root, relative: normalized, key: normalized } : null;
    })();
  if (!place) return null;
  const normalized = place.relative;
  if (!normalized) return null;
  // The one reader every context path goes through: a traceback or @-mention naming config/secrets.json
  // must not put its contents in the prompt (audit C4).
  if (isSecretFilePath(normalized) || isSecretFilePath(place.key)) return null;
  const resolved = await resolveWorkspacePath(place.root, normalized);
  if (!resolved) return null;
  try {
    // M4: never pull a huge or binary file into memory or into the model prompt.
    const stat = await fs.stat(resolved);
    if (!stat.isFile() || stat.size > MAX_TEXT_FILE_BYTES) return null;
    const buffer = await fs.readFile(resolved);
    if (buffer.subarray(0, 8192).includes(0)) return null;
    return buffer.toString('utf8');
  } catch {
    return null;
  }
}

/** Why a workspace file cannot be read as text, for honest tool errors. */
/** Text files above MAX_TEXT_FILE_BYTES can still be read by line range, up to this size. */
export const MAX_RANGE_READ_BYTES = 512 * 1024 * 1024;

export interface LineRange {
  text: string;
  from: number;
  to: number;
  /** True when lines exist after `to`. */
  more: boolean;
}

/**
 * Stream lines [start, end] from a large text file without loading it. Returns null for anything that is not
 * a regular, non-secret, non-binary file inside the workspace and within MAX_RANGE_READ_BYTES.
 */
export async function readLargeTextRange(root: string, relativePath: string, start: number, end: number): Promise<LineRange | null> {
  const normalized = normalizeContextPath(relativePath);
  if (!normalized || isSecretFilePath(normalized)) return null;
  const resolved = await resolveWorkspacePath(root, normalized);
  if (!resolved) return null;
  try {
    const stat = await fs.stat(resolved);
    if (!stat.isFile() || stat.size > MAX_RANGE_READ_BYTES) return null;
    const handle = await fs.open(resolved, 'r');
    try {
      const probe = Buffer.alloc(8192);
      const { bytesRead } = await handle.read(probe, 0, probe.length, 0);
      if (probe.subarray(0, bytesRead).includes(0)) return null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
  const stream = createReadStream(resolved, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  const picked: string[] = [];
  let lineNo = 0;
  let more = false;
  try {
    for await (const line of lines) {
      lineNo += 1;
      if (lineNo < start) continue;
      if (lineNo > end) {
        more = true;
        break;
      }
      picked.push(line);
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  if (!picked.length) return null;
  return { text: picked.join('\n'), from: start, to: start + picked.length - 1, more };
}

export async function describeUnreadableFile(root: string, relativePath: string): Promise<string> {
  const resolved = await resolveWorkspacePath(root, normalizeContextPath(relativePath));
  if (!resolved) return 'not found, or outside the project';
  try {
    const stat = await fs.stat(resolved);
    if (stat.isDirectory()) return 'a directory (use list_files)';
    if (stat.size > MAX_TEXT_FILE_BYTES) return `too large (${Math.round(stat.size / 1024)} KiB; limit ${MAX_TEXT_FILE_BYTES / 1024 / 1024} MiB to load whole)`;
    const handle = await fs.open(resolved, 'r');
    try {
      const probe = Buffer.alloc(8192);
      const { bytesRead } = await handle.read(probe, 0, probe.length, 0);
      if (probe.subarray(0, bytesRead).includes(0)) return 'binary (use analyze_image for images, ocr_document for PDFs)';
    } finally {
      await handle.close();
    }
    return 'unreadable';
  } catch {
    return 'not found';
  }
}

/** Segment-aware prefix test: "src/a" contains "src/a/x.ts" but not "src/ab.ts" (M3). */
export function isUnderPath(filePath: string, prefix: string): boolean {
  const file = normalizeContextPath(filePath);
  const base = normalizeContextPath(prefix);
  if (!base) return true;
  return file === base || file.startsWith(`${base}/`);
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
