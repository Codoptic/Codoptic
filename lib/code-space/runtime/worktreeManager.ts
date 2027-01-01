import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { HIDDEN_FOLDER_NAMES } from '@/lib/agent/repo/ignoreDefaults';
import { describeExcluded, planCommit, type ExcludedFile } from './commitSafety';

// Folders the project's own file tree and index already leave out (build output, caches). What a run builds there is rebuilt,
// not work, so a copy holding only those is not kept for them.
const MADE_FOLDERS = new Set<string>(HIDDEN_FOLDER_NAMES);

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

/** Folders a helper is working in, by real path. A sweep leaves them alone until the helper hands its work over. */
const heldFolders = new Set<string>();
const HELPER_FOLDER = 'helper-';

function realOrSelf(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return target;
  }
}

/** True while a helper works in this folder: a helper that has not yet handed over its work is not a leftover. */
export function isHeldWorktree(folder: string): boolean {
  return heldFolders.has(realOrSelf(folder));
}

const START_REF = 'refs/worktree/codoptic-start';

/**
 * The files that differ between where a copy started and its last commit: work the run committed itself, which leaves a clean folder.
 * A copy from before the start was recorded is measured from where it left the project.
 */
function workSince(root: string, dest: string): string[] {
  const run = (args: string[], cwd = dest) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const recorded = run(['rev-parse', '-q', '--verify', START_REF]).stdout.trim();
  const start = recorded || run(['merge-base', 'HEAD', run(['rev-parse', 'HEAD'], root).stdout.trim()]).stdout.trim();
  if (!start) return [];
  return run(['diff', '--name-only', '-z', start, 'HEAD']).stdout.split('\0').filter(Boolean);
}

/** How many of a worktree's commits no branch or tag holds: removing the folder would leave nothing pointing at them. */
export function unsavedCommits(dest: string): number {
  const counted = spawnSync('git', ['rev-list', '--count', 'HEAD', '--not', '--branches', '--tags', '--remotes'], { cwd: dest, encoding: 'utf8' });
  return counted.status === 0 ? Number(counted.stdout.trim()) || 0 : 0;
}

/** `ref` is what it starts from: the last commit unless said otherwise. No branch is made. */
export function addWorktree(root: string, packageId: string, ref = 'HEAD'): { ok: boolean; path: string; output: string } {
  const dest = worktreePath(root, packageId);
  // A project folder inside a larger repository would get a worktree of the whole repository, with the wrong root.
  if (!isRepositoryTop(root)) return { ok: false, path: dest, output: 'The project folder is not the top of a git repository.' };
  mkdirSync(path.dirname(dest), { recursive: true });
  spawnSync('git', ['worktree', 'prune'], { cwd: root });
  const result = spawnSync('git', ['worktree', 'add', '--detach', dest, ref], { cwd: root, encoding: 'utf8' });
  if (result.status === 0) linkDependencies(root, dest);
  // Where it started, in a ref of the worktree's own that goes with it: what the run commits itself is counted from here (workSince).
  if (result.status === 0) spawnSync('git', ['update-ref', START_REF, 'HEAD'], { cwd: dest });
  // A helper's folder can be the only copy of its work, and a merge in another run must not sweep it away mid-task.
  if (result.status === 0 && packageId.startsWith(HELPER_FOLDER)) heldFolders.add(realOrSelf(dest));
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
 * `committed` is false when there was nothing to commit, or git (or a commit hook) refused; `problem` says why.
 */
export function commitWorktree(dest: string, message: string): { committed: boolean; excluded: ExcludedFile[]; problem?: string } {
  const run = (args: string[]) => spawnSync('git', args, { cwd: dest, encoding: 'utf8' });
  const plan = planCommit(dest, { leaveOut: dependencyLinks(dest) });
  // Not being able to look is not the same as nothing to save: the work is still only in the folder.
  if (plan.error) return { committed: false, excluded: plan.excluded, problem: `Git could not list the changes in ${dest}: ${plan.error}` };
  if (!plan.files.length) return { committed: false, excluded: plan.excluded };
  const added = run(['add', '-A', '--', ...plan.files]);
  const made = added.status === 0 ? run([...COMMIT_IDENTITY, 'commit', '-q', '--no-verify', '--only', '-m', message.slice(0, 200), '--', ...plan.files]) : added;
  return made.status === 0
    ? { committed: true, excluded: plan.excluded }
    : { committed: false, excluded: plan.excluded, problem: `Git refused the save in ${dest}: ${refusalLine(made)}` };
}

/** True when the project holds the same regular file at this path: a copy of its own, not work the run made. */
function sameFileInProject(root: string, folder: string, name: string): boolean {
  try {
    const mine = lstatSync(path.join(folder, name));
    const theirs = lstatSync(path.join(root, name));
    if (!mine.isFile() || !theirs.isFile() || mine.size !== theirs.size) return false;
    return readFileSync(path.join(folder, name)).equals(readFileSync(path.join(root, name)));
  } catch {
    return false;
  }
}

/**
 * Ignored files in a copy that the project does not hold as the same bytes: a run made them, and git keeps none of them, so
 * removing the copy would lose them. A file of the same name that differs is the run's work too. `leaveOut` takes pathspecs for
 * the folders the copy links to, which are never the copy's own work.
 */
export function ignoredLeftBehind(root: string, folder: string, leaveOut: string[]): string[] {
  const listed = spawnSync('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', '.', ...leaveOut], { cwd: folder, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return (listed.stdout ?? '').split('\0').filter(Boolean)
    .filter((name) => !name.split('/').slice(0, -1).some((segment) => MADE_FOLDERS.has(segment)))
    .filter((name) => !sameFileInProject(root, folder, name));
}

/** The note the person and the lead read when a folder is kept for output git does not keep. */
export function ignoredNote(names: string[]): string {
  const shown = names.slice(0, 12).join(', ') + (names.length > 12 ? ', ...' : '');
  return `Git does not keep these files the run made, so they are only in the folder: ${shown}.`;
}

export function removeWorktree(root: string, packageId: string): boolean {
  const dest = worktreePath(root, packageId);
  heldFolders.delete(realOrSelf(dest));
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
  /** Nothing git keeps was changed: only ignored output, such as a build, is left in the folder. */
  nothingToSave?: true;
}

const COMMIT_IDENTITY = ['-c', 'user.name=Codoptic helper', '-c', 'user.email=helper@codoptic.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

/** The first line git, or a commit hook, printed when it refused, so the person sees why. */
export function refusalLine(result: { stderr?: string | null; stdout?: string | null }): string {
  return (result.stderr || result.stdout || '').split('\n').map((line) => line.trim()).find(Boolean) ?? 'git refused it';
}

/**
 * Save what a helper changed in its worktree on a new branch, then remove the folder. The branch keeps the work, so
 * the parent brings it in with merge_branch. A helper that changed nothing leaves nothing behind. If the commit fails
 * the folder is kept, so the work is not lost; so is a folder whose only changes look like secrets.
 */
export function handOffWorktree(root: string, packageId: string, branch: string, message: string): WorktreeHandoff {
  try {
    return saveHelperWork(root, packageId, branch, message);
  } finally {
    // Kept or removed, the helper has handed over, so the folder is judged by what it holds rather than held.
    heldFolders.delete(realOrSelf(worktreePath(root, packageId)));
  }
}

function saveHelperWork(root: string, packageId: string, branch: string, message: string): WorktreeHandoff {
  pruneMergedHelperBranches(root);
  const dest = worktreePath(root, packageId);
  const run = (args: string[]) => spawnSync('git', args, { cwd: dest, encoding: 'utf8' });
  const plan = planCommit(dest, { leaveOut: dependencyLinks(dest) });
  if (plan.error) return { branch: null, files: [], problem: `git status failed: ${plan.error}` };
  const committed = workSince(root, dest);
  if (!plan.files.length && !committed.length) {
    const kept = ignoredLeftBehind(root, dest, dependencyLinks(dest));
    if (plan.excluded.length || kept.length) return { branch: null, files: [], excluded: plan.excluded, problem: keptProblem(dest, plan.excluded, kept), ...(plan.excluded.length ? {} : { nothingToSave: true as const }) };
    removeWorktree(root, packageId);
    return { branch: null, files: [] };
  }
  const steps: Array<{ name: string; args: string[] }> = [
    { name: 'checkout', args: ['checkout', '-q', '-b', branch] },
    // Nothing to commit when the run committed all of it itself: the branch then holds its own commits.
    ...(plan.files.length ? [
      { name: 'add', args: ['add', '-A', '--', ...plan.files] },
      { name: 'commit', args: [...COMMIT_IDENTITY, 'commit', '-q', '--no-verify', '--only', '-m', message.slice(0, 200), '--', ...plan.files] },
    ] : []),
  ];
  for (const step of steps) {
    const result = run(step.args);
    if (result.status !== 0) return { branch: null, files: [], excluded: plan.excluded, problem: `git ${step.name} failed: ${refusalLine(result)}. The helper's files are still in ${dest}.` };
  }
  const files = workSince(root, dest);
  // Kept back secrets and ignored output stay in the folder, so the folder is kept too.
  const kept = ignoredLeftBehind(root, dest, dependencyLinks(dest));
  if (plan.excluded.length || kept.length) return { branch, files, excluded: plan.excluded, problem: keptProblem(dest, plan.excluded, kept) };
  removeWorktree(root, packageId);
  return { branch, files, excluded: plan.excluded };
}

/** Why a helper's folder stays: the secret-named files left out, and the ignored output git does not keep. */
function keptProblem(dest: string, excluded: ExcludedFile[], ignored: string[]): string {
  return [excluded.length ? describeExcluded(excluded) : '', ignored.length ? ignoredNote(ignored) : '', `The folder is kept at ${dest}.`].filter(Boolean).join(' ');
}
