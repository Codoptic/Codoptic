/**
 * The git facts a drift check needs: the current commit, and which files were renamed between the commit a diagram was
 * drawn from and now. Every call uses argument arrays through the hardened git wrapper, with a timeout, so a repository's
 * own config cannot run code and a slow repository cannot hang the check.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hardenGitArgs, HARDENED_GIT_ENV } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';

const execFileAsync = promisify(execFile);

export const GIT_TIMEOUT_MS = 10_000;

/** A commit id as git prints it, short or full. Anything else (including a leading dash) is refused before git sees it. */
export function isCommitId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{7,64}$/i.test(value);
}

/** Runs git in `root` and returns its stdout as text. Throws when git fails or times out. */
export async function runGitText(root: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', hardenGitArgs(['-C', root, ...args]), {
    env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV),
    maxBuffer: 16 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
  });
  return result.stdout;
}

export interface GitContext {
  /** Whether the folder is inside a git work tree. */
  isGit: boolean;
  /** Folder of the project relative to the repository top, with a trailing slash, or '' when they are the same. */
  prefix: string;
  /** HEAD as a full commit id, or null when there is none (an empty repository). */
  head: string | null;
}

export async function gitContext(root: string): Promise<GitContext> {
  try {
    const inside = (await runGitText(root, ['rev-parse', '--is-inside-work-tree'])).trim();
    if (inside !== 'true') return { isGit: false, prefix: '', head: null };
  } catch {
    return { isGit: false, prefix: '', head: null };
  }
  const prefix = (await runGitText(root, ['rev-parse', '--show-prefix']).catch(() => '')).trim();
  const head = await runGitText(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).then((s) => s.trim() || null, () => null);
  return { isGit: true, prefix, head };
}

/**
 * Renames and moves between `commit` and the working tree, as old path → new path. Only paths inside the project
 * folder are returned, relative to it. Returns an empty map when the commit is unknown to the repository.
 */
export async function renamesSince(root: string, commit: string, prefix: string): Promise<Map<string, string>> {
  const renames = new Map<string, string>();
  let out: string;
  try {
    out = await runGitText(root, ['diff', '--name-status', '-M', '-z', commit, '--']);
  } catch {
    return renames;
  }
  const fields = out.split('\0');
  for (let i = 0; i < fields.length; i += 1) {
    const status = fields[i];
    if (!status) continue;
    if (status.startsWith('R')) {
      const from = fields[i + 1] ?? '';
      const to = fields[i + 2] ?? '';
      i += 2;
      if (from.startsWith(prefix) && to.startsWith(prefix)) renames.set(from.slice(prefix.length), to.slice(prefix.length));
    } else {
      // Every other status has one path: M, A, D, T, and the rest. Skip it.
      i += 1;
    }
  }
  return renames;
}
