import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FORBIDDEN_PREFIXES = ['/etc', '/var', '/usr', '/bin', '/sbin', '/System', '/Library', '/private/etc', '/private/var', '/root', '/boot', '/dev', '/proc', '/sys'];
const FORBIDDEN_NAMES = ['.ssh', '.aws', '.config', '.gnupg', '.kube', '.docker', '.azure', '.gcloud', '.password-store'];
/** Credential folders that no project legitimately contains, so they are refused as children too. */
export const CREDENTIAL_FOLDERS = ['.ssh', '.aws', '.gnupg', '.kube', '.azure', '.gcloud', '.password-store'];

/**
 * Writes the Code Space API refuses under any project: version-control internals and credential
 * folders. Editing a project file, including a local .env, stays allowed (the user's own editor).
 */
export function isProtectedWriteTarget(relativePath: string): boolean {
  return relativePath
    .split('/')
    .filter(Boolean)
    // The default macOS and Windows file systems treat .GIT as .git.
    .map((segment) => segment.toLowerCase())
    .some((segment) => segment === '.git' || CREDENTIAL_FOLDERS.includes(segment));
}

/** Longer than any path macOS or Linux accepts. */
const MAX_PATH_CHARS = 4096;

export interface PathGuardResult {
  ok: boolean;
  resolved: string;
  reason?: string;
}

export interface BrowsePathResult extends PathGuardResult {
  browseRoot: string;
  prefix: string | null;
}

/** Optional allow-list (colon-separated absolute folders). When set, project roots must live inside one. */
function configuredWorkspaceRoots(): string[] {
  return (process.env.CODOPTIC_WORKSPACE_ROOTS ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => path.resolve(entry.startsWith('~') ? path.join(os.homedir(), entry.slice(1)) : entry));
}

function isInside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

/** The form the default macOS and Windows file systems compare names in: case and Unicode composition do not matter. */
function foldName(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** `isInside`, judged the way the file system judges it, so `~/library` is `~/Library`. */
function isInsideFolded(parent: string, child: string): boolean {
  return isInside(foldName(parent), foldName(child));
}

function realOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * `allowSensitive` lifts the system/credential-folder rules (repo import). `allowBroad` is for the
 * folder browser, which must be able to list the home directory so a project can be picked; every
 * project root, file, terminal and agent route uses the strict default.
 */
export function guardPath(input: string, opts: { allowSensitive?: boolean; allowBroad?: boolean } = {}): PathGuardResult {
  if (!input || typeof input !== 'string') {
    return { ok: false, resolved: '', reason: 'Path is required' };
  }
  // No real path has either, and the file system throws on both.
  if (input.includes('\0') || input.length > MAX_PATH_CHARS) return { ok: false, resolved: '', reason: 'That is not a valid path.' };
  let resolved = input;
  if (resolved.startsWith('~')) {
    resolved = path.join(os.homedir(), resolved.slice(1));
  }
  resolved = path.resolve(resolved);

  if (resolved === '/') {
    return { ok: false, resolved, reason: 'Refusing root directory' };
  }
  if (!opts.allowSensitive) {
    // Judge the real location too, so a symlink named "work" that points at ~/.ssh is refused.
    for (const candidate of new Set([resolved, realOrSelf(resolved)])) {
      for (const prefix of FORBIDDEN_PREFIXES) {
        if (isInsideFolded(prefix, candidate)) {
          return { ok: false, resolved, reason: `Path inside ${prefix} is blocked by default` };
        }
      }
      // Codoptic's own folder cannot be a project, and its alert and approval stores never can (audit F-16). Its per-project
      // state stays allowed: isolated worktrees live there.
      for (const stateRoot of [path.join(os.homedir(), '.codoptic'), process.env.CODOPTIC_STATE_DIR].filter((item): item is string => Boolean(item))) {
        const refuse = { ok: false, resolved, reason: 'Codoptic keeps its own files in that folder, so it cannot be used as a project.' };
        if (candidate === realOrSelf(stateRoot)) return refuse;
        for (const store of ['alerts', 'approvals', 'remote']) if (isInside(realOrSelf(path.join(stateRoot, store)), candidate)) return refuse;
      }
      const segments = candidate.split(path.sep).filter(Boolean);
      for (const seg of segments) {
        if (FORBIDDEN_NAMES.includes(foldName(seg))) {
          return { ok: false, resolved, reason: `Path contains sensitive segment "${seg}"` };
        }
      }
      if (segments.length < 2) {
        return { ok: false, resolved, reason: 'Path is too shallow' };
      }
    }
    // ~/Library holds launch agents, keychains and app state, so no project root may sit under it.
    // iCloud Drive projects live under ~/Library/Mobile Documents and stay allowed.
    const libraryRoot = path.join(realOrSelf(os.homedir()), 'Library');
    const realCandidate = realOrSelf(resolved);
    if (isInsideFolded(libraryRoot, realCandidate) && !isInsideFolded(path.join(libraryRoot, 'Mobile Documents'), realCandidate)) {
      return { ok: false, resolved, reason: 'Folders under ~/Library are blocked, except iCloud Drive projects.' };
    }
    if (!opts.allowBroad) {
      // A project root equal to (or above) the home directory exposes every dotfile and credential in it.
      const home = realOrSelf(os.homedir());
      const real = realOrSelf(resolved);
      if (isInside(real, home)) {
        return { ok: false, resolved, reason: 'Open a project folder inside your home directory, not the home directory or a folder above it.' };
      }
      const roots = configuredWorkspaceRoots();
      if (roots.length && !roots.some((root) => isInside(realOrSelf(root), real))) {
        return { ok: false, resolved, reason: 'Path is outside CODOPTIC_WORKSPACE_ROOTS.' };
      }
    }
  }
  return { ok: true, resolved };
}

// Motivation vs Logic: the folder browser needs a safe way to interpret trailing `~` as a
// sibling-prefix search without teaching every caller how to split/guard the path on its own.
// We keep the exact-path guard unchanged and add this narrow resolver so browse and scan logic
// can share one interpretation at the edge.
export function resolveBrowsePath(input: string, opts: { allowSensitive?: boolean } = {}): BrowsePathResult {
  if (!input || typeof input !== 'string') {
    return { ok: false, resolved: '', browseRoot: '', prefix: null, reason: 'Path is required' };
  }

  const trimmed = input.trim();
  const isPrefixSearch = trimmed.endsWith('~');
  const candidate = isPrefixSearch ? trimmed.slice(0, -1) : trimmed;
  const guard = guardPath(candidate, { ...opts, allowBroad: true });
  if (!guard.ok) {
    return { ok: false, resolved: guard.resolved, browseRoot: '', prefix: null, reason: guard.reason };
  }

  if (!isPrefixSearch) {
    return { ok: true, resolved: guard.resolved, browseRoot: guard.resolved, prefix: null };
  }

  const browseRootCandidate = path.dirname(guard.resolved);
  const browseRootGuard = guardPath(browseRootCandidate, { ...opts, allowBroad: true });
  if (!browseRootGuard.ok) {
    return {
      ok: false,
      resolved: guard.resolved,
      browseRoot: browseRootGuard.resolved,
      prefix: null,
      reason: browseRootGuard.reason,
    };
  }

  return {
    ok: true,
    resolved: guard.resolved,
    browseRoot: browseRootGuard.resolved,
    prefix: path.basename(guard.resolved),
  };
}

export function defaultRepoPath(): string {
  if (process.env.CODOPTIC_DEFAULT_REPO_PATH) {
    return process.env.CODOPTIC_DEFAULT_REPO_PATH;
  }
  return path.resolve(process.cwd(), '..');
}
