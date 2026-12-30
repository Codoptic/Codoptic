import { spawnSync } from 'node:child_process';
import { hardenGitArgs, HARDENED_GIT_ENV } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';
import { addWorktree } from '../worktreeManager';
import { keepRunCopy } from '../runCopies';

/**
 * Git steps for delivery. None of them touches the person's own checkout, branch or files: fetch only moves the remote-tracking
 * branch, and a copy is a new worktree on its own branch made from the fetched default branch.
 */
const git = (cwd: string, args: string[]) => spawnSync('git', hardenGitArgs(['-C', cwd, ...args]), { encoding: 'utf8', env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV) });

const short = (text: string) => (text || '').split('\n').find((line) => line.trim())?.slice(0, 240) ?? 'git failed';

/** The branch GitHub treats as the default (the remote's HEAD), read from the remote itself. */
export function defaultBranchOf(root: string): { ok: true; branch: string } | { ok: false; why: string } {
  const out = git(root, ['ls-remote', '--symref', 'origin', 'HEAD']);
  if (out.status !== 0) return { ok: false, why: `The default branch could not be read from GitHub: ${short(out.stderr)}` };
  const match = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(out.stdout);
  return match ? { ok: true, branch: match[1]! } : { ok: false, why: 'GitHub did not say which branch is the default.' };
}

/** Fetches the default branch into its remote-tracking name. The checkout, its branch and its files do not change. */
export function fetchDefault(root: string, branch: string): { ok: true } | { ok: false; why: string } {
  const out = git(root, ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  return out.status === 0 ? { ok: true } : { ok: false, why: `Could not fetch ${branch} from GitHub: ${short(out.stderr)}` };
}

/** A new worktree on its own branch, starting at `startRef`. Its base is the commit it started from. */
export function makeCopyFrom(root: string, startRef: string, id: string): { ok: true; path: string; branch: string; base: string } | { ok: false; why: string } {
  const made = addWorktree(root, id, startRef);
  if (!made.ok) return { ok: false, why: `The copy could not be made: ${short(made.output)}` };
  const branch = `codoptic/${id}`;
  const named = git(made.path, ['checkout', '-q', '-b', branch]);
  if (named.status !== 0) return { ok: false, why: `The copy's branch could not be made: ${short(named.stderr)}` };
  const base = git(made.path, ['rev-parse', 'HEAD']).stdout.trim();
  return { ok: true, path: made.path, branch, base };
}

/** Fetch the default branch, then copy from it. A failed fetch starts nothing and says why. */
export function copyFromDefault(root: string, id: string): { ok: true; path: string; branch: string; base: string } | { ok: false; why: string } {
  const named = defaultBranchOf(root);
  if (!named.ok) return named;
  const fetched = fetchDefault(root, named.branch);
  if (!fetched.ok) return fetched;
  const made = makeCopyFrom(root, `refs/remotes/origin/${named.branch}`, id);
  if (made.ok) keepRunCopy({ path: made.path, branch: made.branch }, `Issue work on ${named.branch}`);
  return made;
}
