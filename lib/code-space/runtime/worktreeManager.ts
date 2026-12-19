import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';

// A package id becomes a folder name, so it must be one plain segment. "..", ".", separators and empty ids are refused (audit M-06).
const WORKTREE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function worktreePath(root: string, packageId: string): string {
  if (!WORKTREE_ID.test(packageId)) throw new Error(`Invalid worktree id "${packageId.slice(0, 40)}": use letters, digits, "-" or "_".`);
  return projectStatePath(root, 'worktrees', packageId);
}

export function addWorktree(root: string, packageId: string): { ok: boolean; path: string; output: string } {
  const dest = worktreePath(root, packageId);
  const result = spawnSync('git', ['worktree', 'add', dest, 'HEAD'], { cwd: root, encoding: 'utf8' });
  return { ok: result.status === 0, path: dest, output: `${result.stdout}${result.stderr}` };
}

export function removeWorktree(root: string, packageId: string): boolean {
  const dest = worktreePath(root, packageId);
  const result = spawnSync('git', ['worktree', 'remove', '--force', dest], { cwd: root, encoding: 'utf8' });
  return result.status === 0;
}
