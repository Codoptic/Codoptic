/**
 * One definition of "this path belongs to this subagent" (audit M-05). The governor, the edit tools and the
 * tests all use it, so a path that the governor forbids cannot be written by a helper.
 */

export interface PathOwnership {
  /** Repo-relative patterns: an exact file, a folder as "dir/**", or "**" for the whole repo. Empty allows nothing. */
  allowedPaths: string[];
  /** Repo-relative patterns that are never writable, even when allowed. */
  forbiddenPaths: string[];
}

/**
 * Normalises a repo-relative path. Returns null when the path is absolute, drive-qualified, empty, or contains a
 * ".." segment, so a path that could leave the repo is never treated as owned.
 */
export function normalizeRepoPath(file: string): string | null {
  const unified = file.replace(/\\/g, '/').trim();
  if (!unified || unified.startsWith('/') || /^[a-zA-Z]:/.test(unified)) return null;
  const parts: string[] = [];
  for (const segment of unified.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return null;
    parts.push(segment);
  }
  return parts.length ? parts.join('/') : null;
}

/** Whether a normalised path matches a pattern: an exact file, or a folder whose contents are "dir/**". */
function matchesPattern(normalized: string, pattern: string): boolean {
  if (pattern === '**') return true;
  if (pattern.endsWith('/**')) {
    const base = normalizeRepoPath(pattern.slice(0, -3));
    if (!base) return false;
    return normalized === base || normalized.startsWith(`${base}/`);
  }
  const exact = normalizeRepoPath(pattern);
  return exact !== null && normalized === exact;
}

export function isForbiddenPath(file: string, forbidden: string[]): boolean {
  const normalized = normalizeRepoPath(file);
  if (normalized === null) return true;
  return forbidden.some((pattern) => matchesPattern(normalized, pattern));
}

/** Whether a path may be written under this ownership. A path that is forbidden, escapes the repo, or is not allowed is refused. */
export function isOwnedPath(file: string, ownership: PathOwnership): boolean {
  const normalized = normalizeRepoPath(file);
  if (normalized === null) return false;
  if (ownership.forbiddenPaths.some((pattern) => matchesPattern(normalized, pattern))) return false;
  return ownership.allowedPaths.some((pattern) => matchesPattern(normalized, pattern));
}
