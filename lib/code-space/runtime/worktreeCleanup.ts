import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { getRunAbortSignal } from './runAbortRegistry';
import { hasEnded, listRunRecords } from './runIndex';
import { dependencyLinks, ignoredLeftBehind, isHeldWorktree } from './worktreeManager';

/** A copy folder Codoptic made, and why it stays. */
export interface KeptCopy { path: string; branch: string; why: string }

const git = (cwd: string, args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' });

function realOrSelf(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return target;
  }
}

/** The copy folders of this project (run copies and helper folders), with the branch each one is on. */
export function copyFolders(root: string): Array<{ path: string; branch: string | null }> {
  const base = realOrSelf(projectStatePath(root, 'worktrees'));
  const listed = git(root, ['worktree', 'list', '--porcelain']).stdout ?? '';
  const folders: Array<{ path: string; branch: string | null }> = [];
  for (const block of listed.split('\n\n')) {
    const location = /^worktree (.+)$/m.exec(block)?.[1];
    if (!location || !location.startsWith(`${base}${path.sep}`)) continue;
    const ref = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null;
    folders.push({ path: location, branch: ref });
  }
  return folders;
}

/** Why a copy stays, or null when it may go: its branch is already in the project (or it never got a commit of its own) and it has nothing unsaved. */
function keepReason(root: string, folder: { path: string; branch: string | null }): string | null {
  if (git(folder.path, ['status', '--porcelain', '--', '.', ...dependencyLinks(folder.path)]).stdout?.trim()) return 'It has unsaved changes.';
  if (ignoredLeftBehind(root, folder.path, dependencyLinks(folder.path)).length) return 'It holds ignored files the run made, which git does not keep.';
  if (!folder.branch) return 'It is not on a branch, so its work cannot be checked.';
  const inProject = git(root, ['merge-base', '--is-ancestor', folder.branch, 'HEAD']).status === 0;
  return inProject ? null : 'Its branch has commits that are not in the project yet. Bring them in with merge_branch.';
}

/** Folders a run is still using: a run that has not ended, or that sleeps and goes on later. Their copies are never swept. */
export async function activeProjectRoots(): Promise<Set<string>> {
  const isLive = (id: string) => getRunAbortSignal(id)?.aborted === false;
  const runs = await listRunRecords(isLive, 500).catch(() => []);
  return new Set(runs.filter((run) => !hasEnded(run.state) || run.state === 'asleep').map((run) => realOrSelf(run.projectRoot)));
}

/** Copies that stay, each with the reason. What other code shows the person. */
export function keptCopies(root: string): KeptCopy[] {
  return copyFolders(root).flatMap((folder) => {
    const why = keepReason(root, folder);
    return why ? [{ path: folder.path, branch: folder.branch ?? '', why }] : [];
  });
}

/**
 * Removes the copies that are merged into the project or changed nothing, and keeps every other one. The folder goes
 * without force: git also refuses it when anything unsaved is in it. The branch is deleted only when git confirms it is merged.
 */
export function sweepCopies(root: string, inUse: ReadonlySet<string> = new Set()): { removed: string[]; kept: KeptCopy[] } {
  const removed: string[] = [];
  for (const folder of copyFolders(root)) {
    if (inUse.has(folder.path) || isHeldWorktree(folder.path) || keepReason(root, folder)) continue;
    // The dependency links are removed first (they are links, so only the link goes), because git will not remove a folder holding untracked files.
    for (const link of dependencyLinks(folder.path)) {
      const name = link.replace(/^:\(exclude,top\)/, '');
      try {
        if (lstatSync(path.join(folder.path, name)).isSymbolicLink()) unlinkSync(path.join(folder.path, name));
      } catch {
        // Already gone.
      }
    }
    if (git(root, ['worktree', 'remove', folder.path]).status !== 0) continue;
    removed.push(folder.path);
    if (folder.branch) git(root, ['branch', '-d', folder.branch]);
  }
  return { removed, kept: keptCopies(root) };
}
