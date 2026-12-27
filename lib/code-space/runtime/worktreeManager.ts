import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { describeExcluded, planCommit, type ExcludedFile } from './commitSafety';

// A package id becomes a folder name, so it must be one plain segment. "..", ".", separators and empty ids are refused (audit M-06).
const WORKTREE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function worktreePath(root: string, packageId: string): string {
  if (!WORKTREE_ID.test(packageId)) throw new Error(`Invalid worktree id "${packageId.slice(0, 40)}": use letters, digits, "-" or "_".`);
  return projectStatePath(root, 'worktrees', packageId);
}

/** True when `root` is the top folder of its own git repository, not a folder inside someone else's. */
export function isRepositoryTop(root: string): boolean {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8' });
  if (top.status !== 0) return false;
  try {
    return realpathSync(top.stdout.trim()) === realpathSync(root);
  } catch {
    return false;
  }
}

/** `ref` is what it starts from: the last commit unless said otherwise. No branch is made. */
export function addWorktree(root: string, packageId: string, ref = 'HEAD'): { ok: boolean; path: string; output: string } {
  const dest = worktreePath(root, packageId);
  // A project folder inside a larger repository would get a worktree of the whole repository, with the wrong root.
  if (!isRepositoryTop(root)) return { ok: false, path: dest, output: 'The project folder is not the top of a git repository.' };
  spawnSync('git', ['worktree', 'prune'], { cwd: root });
  const result = spawnSync('git', ['worktree', 'add', '--detach', dest, ref], { cwd: root, encoding: 'utf8' });
  if (result.status === 0) linkDependencies(root, dest);
  return { ok: result.status === 0, path: dest, output: `${result.stdout}${result.stderr}` };
}

/** Folders of installed dependencies. Git ignores them, so a new worktree has none and its tests and builds cannot run. */
const DEPENDENCY_FOLDERS = ['node_modules', '.venv', 'venv', 'vendor'];

/** Gives a worktree the project's installed dependencies through links. Only folders git ignores: a tracked one is there already. */
function linkDependencies(root: string, dest: string): void {
  for (const name of DEPENDENCY_FOLDERS) {
    const source = `${root}/${name}`;
    const target = `${dest}/${name}`;
    try {
      if (existsSync(target) || !lstatSync(source).isDirectory()) continue;
      if (spawnSync('git', ['check-ignore', '-q', `${name}/`], { cwd: root }).status !== 0) continue;
      symlinkSync(source, target, 'dir');
    } catch {
      // Without the folder there is nothing to link; a helper that needs it is told by its own command.
    }
  }
}

/** The dependency links this module made, as pathspecs to leave out: "node_modules/" in .gitignore does not match a link. */
export function dependencyLinks(dest: string): string[] {
  return DEPENDENCY_FOLDERS.filter((name) => {
    try {
      return lstatSync(`${dest}/${name}`).isSymbolicLink();
    } catch {
      return false;
    }
  }).map((name) => `:(exclude,top)${name}`);
}

/**
 * Commits what a run left in its copy to the branch it is on. Files that look like secrets are left out and named back.
 * `committed` is false when there was nothing to commit, or git refused.
 */
export function commitWorktree(dest: string, message: string): { committed: boolean; excluded: ExcludedFile[] } {
  const run = (args: string[]) => spawnSync('git', args, { cwd: dest, encoding: 'utf8' });
  const plan = planCommit(dest, { leaveOut: dependencyLinks(dest) });
  if (!plan.files.length) return { committed: false, excluded: plan.excluded };
  const committed = run(['add', '-A', '--', ...plan.files]).status === 0
    && run([...COMMIT_IDENTITY, 'commit', '-q', '--no-verify', '--only', '-m', message.slice(0, 200), '--', ...plan.files]).status === 0;
  return { committed, excluded: plan.excluded };
}

/**
 * Ignored files in a copy that the project does not have: a run made them, and git keeps none of them, so removing the copy would
 * lose them. `leaveOut` takes pathspecs for the folders the copy links to, which are never the copy's own work.
 */
export function ignoredLeftBehind(root: string, folder: string, leaveOut: string[]): string[] {
  const listed = spawnSync('git', ['status', '--porcelain', '--ignored', '--', '.', ...leaveOut], { cwd: folder, encoding: 'utf8' });
  return (listed.stdout ?? '').split('\n')
    .filter((line) => line.startsWith('!! '))
    .map((line) => line.slice(3).replace(/\/$/, ''))
    .filter((name) => !existsSync(path.join(root, name)));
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
  /** Changed files left out of the commit because they look like secrets. */
  excluded?: ExcludedFile[];
  /** Why the work could not be saved, when it could not. The folder is kept in that case. */
  problem?: string;
}

const COMMIT_IDENTITY = ['-c', 'user.name=Codoptic helper', '-c', 'user.email=helper@codoptic.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

/**
 * Save what a helper changed in its worktree on a new branch, then remove the folder. The branch keeps the work, so
 * the parent brings it in with merge_branch. A helper that changed nothing leaves nothing behind. If the commit fails
 * the folder is kept, so the work is not lost; so is a folder whose only changes look like secrets.
 */
export function handOffWorktree(root: string, packageId: string, branch: string, message: string): WorktreeHandoff {
  pruneMergedHelperBranches(root);
  const dest = worktreePath(root, packageId);
  const run = (args: string[]) => spawnSync('git', args, { cwd: dest, encoding: 'utf8' });
  const plan = planCommit(dest, { leaveOut: dependencyLinks(dest) });
  if (plan.error) return { branch: null, files: [], problem: `git status failed: ${plan.error}` };
  if (!plan.files.length && !plan.excluded.length) {
    removeWorktree(root, packageId);
    return { branch: null, files: [] };
  }
  if (!plan.files.length) return { branch: null, files: [], excluded: plan.excluded, problem: `${describeExcluded(plan.excluded)} The folder is kept at ${dest}.` };
  const steps: Array<{ name: string; args: string[] }> = [
    { name: 'checkout', args: ['checkout', '-q', '-b', branch] },
    { name: 'add', args: ['add', '-A', '--', ...plan.files] },
    { name: 'commit', args: [...COMMIT_IDENTITY, 'commit', '-q', '--no-verify', '--only', '-m', message.slice(0, 200), '--', ...plan.files] },
  ];
  for (const step of steps) {
    const result = run(step.args);
    if (result.status !== 0) return { branch: null, files: [], excluded: plan.excluded, problem: `git ${step.name} failed: ${(result.stderr || result.stdout || '').split('\n')[0]}. The helper's files are still in ${dest}.` };
  }
  const listed = run(['show', '--name-only', '--format=', 'HEAD']);
  const files = listed.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  // Kept back secrets stay in the folder, so the folder is kept too.
  if (plan.excluded.length) return { branch, files, excluded: plan.excluded, problem: `${describeExcluded(plan.excluded)} The folder is kept at ${dest}.` };
  removeWorktree(root, packageId);
  return { branch, files, excluded: plan.excluded };
}
