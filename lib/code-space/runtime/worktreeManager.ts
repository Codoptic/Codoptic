import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';

// A package id becomes a folder name, so it must be one plain segment. "..", ".", separators and empty ids are refused (audit M-06).
const WORKTREE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function worktreePath(root: string, packageId: string): string {
  if (!WORKTREE_ID.test(packageId)) throw new Error(`Invalid worktree id "${packageId.slice(0, 40)}": use letters, digits, "-" or "_".`);
  return projectStatePath(root, 'worktrees', packageId);
}

/** True when `root` is the top folder of its own git repository, not a folder inside someone else's. */
function isRepositoryTop(root: string): boolean {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8' });
  if (top.status !== 0) return false;
  try {
    return realpathSync(top.stdout.trim()) === realpathSync(root);
  } catch {
    return false;
  }
}

export function addWorktree(root: string, packageId: string): { ok: boolean; path: string; output: string } {
  const dest = worktreePath(root, packageId);
  // A project folder inside a larger repository would get a worktree of the whole repository, with the wrong root.
  if (!isRepositoryTop(root)) return { ok: false, path: dest, output: 'The project folder is not the top of a git repository.' };
  const result = spawnSync('git', ['worktree', 'add', dest, 'HEAD'], { cwd: root, encoding: 'utf8' });
  return { ok: result.status === 0, path: dest, output: `${result.stdout}${result.stderr}` };
}

export function removeWorktree(root: string, packageId: string): boolean {
  const dest = worktreePath(root, packageId);
  const result = spawnSync('git', ['worktree', 'remove', '--force', dest], { cwd: root, encoding: 'utf8' });
  return result.status === 0;
}

/**
 * Deletes the codoptic/helper-* branches that are already merged into HEAD, and returns their names. A helper's work waits
 * on its branch for the parent to merge it; once merged the branch is clutter and nothing removed it (QA C-8). An unmerged
 * branch holds work and is never touched, nor is the checked-out one. Never throws.
 */
export function pruneMergedHelperBranches(root: string): string[] {
  const run = (args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  const listed = run(['branch', '--merged', 'HEAD', '--format=%(refname:short)', '--list', 'codoptic/helper-*']);
  if (listed.status !== 0) return [];
  const current = run(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  const removed: string[] = [];
  for (const name of listed.stdout.split('\n').map((line) => line.trim()).filter(Boolean)) {
    if (name === current || !/^codoptic\/helper-[A-Za-z0-9_-]+$/.test(name)) continue;
    if (run(['branch', '-d', name]).status === 0) removed.push(name);
  }
  return removed;
}

export interface WorktreeHandoff {
  /** The branch holding the helper's work, or null when it changed nothing. */
  branch: string | null;
  files: string[];
  /** Why the work could not be saved, when it could not. The folder is kept in that case. */
  problem?: string;
}

const COMMIT_IDENTITY = ['-c', 'user.name=Codoptic helper', '-c', 'user.email=helper@codoptic.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

/**
 * Save what a helper changed in its worktree on a new branch, then remove the folder. The branch keeps the work, so
 * the parent brings it in with an ordinary `git merge`. A helper that changed nothing leaves nothing behind. If the
 * commit fails the folder is kept, so the work is not lost.
 */
export function handOffWorktree(root: string, packageId: string, branch: string, message: string): WorktreeHandoff {
  pruneMergedHelperBranches(root);
  const dest = worktreePath(root, packageId);
  const run = (args: string[]) => spawnSync('git', args, { cwd: dest, encoding: 'utf8' });
  const status = run(['status', '--porcelain']);
  if (status.status !== 0) return { branch: null, files: [], problem: `git status failed: ${(status.stderr || '').split('\n')[0]}` };
  if (!status.stdout.trim()) {
    removeWorktree(root, packageId);
    return { branch: null, files: [] };
  }
  const steps: string[][] = [['checkout', '-q', '-b', branch], ['add', '-A'], [...COMMIT_IDENTITY, 'commit', '-q', '--no-verify', '-m', message.slice(0, 200)]];
  for (const step of steps) {
    const result = run(step);
    if (result.status !== 0) return { branch: null, files: [], problem: `git ${step.find((part) => !part.startsWith('-') && part !== 'user.name=Codoptic helper') ?? 'step'} failed: ${(result.stderr || result.stdout || '').split('\n')[0]}. The helper's files are still in ${dest}.` };
  }
  const listed = run(['show', '--name-only', '--format=', 'HEAD']);
  const files = listed.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  removeWorktree(root, packageId);
  return { branch, files };
}
