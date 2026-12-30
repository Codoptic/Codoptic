import { existsSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { lstatSync } from 'node:fs';
import { holdsCredential, type ExcludedFile } from '../commitSafety';
import { AGENT_STATE_DIRS } from '../localGitExclude';
import { hasEnded } from '../runIndex';
import { onRunSignal } from '../runSignals';
import { isSecretFilePath } from '../repoMap';
import { worktreePath } from '../worktreeManager';
import { READ_TIMEOUT_MS, runGit, WRITE_TIMEOUT_MS } from './gitRun';

/**
 * Git steps for delivery. All asynchronous (see gitRun.ts). None of them touches the person's own checkout, branch or files:
 * fetch only moves the remote-tracking branch, and a copy is a new worktree on its own branch from the fetched default branch.
 */
const short = (text: string) => (text || '').split('\n').find((line) => line.trim())?.slice(0, 240) ?? 'git failed';

/** The branch GitHub treats as the default (the remote's HEAD), read from the remote itself. */
export async function defaultBranchOf(root: string): Promise<{ ok: true; branch: string } | { ok: false; why: string }> {
  const out = await runGit(root, ['ls-remote', '--symref', 'origin', 'HEAD'], { timeoutMs: READ_TIMEOUT_MS });
  if (out.error) return { ok: false, why: `The default branch could not be read from GitHub: ${out.error}` };
  if (out.status !== 0) return { ok: false, why: `The default branch could not be read from GitHub: ${short(out.stderr)}` };
  const match = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(out.stdout);
  return match ? { ok: true, branch: match[1]! } : { ok: false, why: 'GitHub did not say which branch is the default.' };
}

/** Fetches the default branch into its remote-tracking name. The checkout, its branch and its files do not change. */
export async function fetchDefault(root: string, branch: string): Promise<{ ok: true } | { ok: false; why: string }> {
  const out = await runGit(root, ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { timeoutMs: WRITE_TIMEOUT_MS });
  if (out.error) return { ok: false, why: `Could not fetch ${branch} from GitHub: ${out.error}` };
  return out.status === 0 ? { ok: true } : { ok: false, why: `Could not fetch ${branch} from GitHub: ${short(out.stderr)}` };
}

/** Folders of installed dependencies. Git ignores them, so a new worktree has none (the same list as worktreeManager.ts). */
const DEPENDENCY_FOLDERS = ['node_modules', '.venv', 'venv', 'vendor'];

/** Links the project's ignored dependency folders into the copy, as worktreeManager does for its own worktrees. */
async function linkDependencies(root: string, dest: string): Promise<void> {
  for (const name of DEPENDENCY_FOLDERS) {
    const source = path.join(root, name);
    const target = path.join(dest, name);
    try {
      if (existsSync(target) || !lstatSync(source).isDirectory()) continue;
      const ignored = await runGit(root, ['check-ignore', '-q', `${name}/`], { timeoutMs: READ_TIMEOUT_MS });
      if (ignored.status !== 0) continue;
      symlinkSync(source, target, 'dir');
    } catch {
      // Without the folder there is nothing to link; a copy that needs it is told by its own command.
    }
  }
}

/** A new worktree on its own branch, starting at `startRef`. Its base is the commit it started from. */
export async function makeCopyFrom(root: string, startRef: string, id: string): Promise<{ ok: true; path: string; branch: string; base: string } | { ok: false; why: string }> {
  const top = await runGit(root, ['rev-parse', '--show-toplevel'], { timeoutMs: READ_TIMEOUT_MS });
  let isTop = false;
  try {
    isTop = top.status === 0 && realpathSync(top.stdout.trim()) === realpathSync(root);
  } catch {
    isTop = false;
  }
  if (!isTop) return { ok: false, why: 'The project folder is not the top of a git repository, so no copy was made.' };
  const dest = worktreePath(root, id);
  mkdirSync(path.dirname(dest), { recursive: true });
  await runGit(root, ['worktree', 'prune'], { timeoutMs: READ_TIMEOUT_MS });
  const added = await runGit(root, ['worktree', 'add', '--detach', dest, startRef], { timeoutMs: WRITE_TIMEOUT_MS });
  if (added.error) return { ok: false, why: `The copy could not be made: ${added.error}` };
  if (added.status !== 0) return { ok: false, why: `The copy could not be made: ${short(added.stderr || added.stdout)}` };
  await linkDependencies(root, dest);
  const branch = `codoptic/${id}`;
  const named = await runGit(dest, ['checkout', '-q', '-b', branch], { timeoutMs: READ_TIMEOUT_MS });
  if (named.status !== 0) return { ok: false, why: `The copy's branch could not be made: ${short(named.stderr)}` };
  const base = (await runGit(dest, ['rev-parse', 'HEAD'], { timeoutMs: READ_TIMEOUT_MS })).stdout.trim();
  return { ok: true, path: dest, branch, base };
}

/** Fetch the default branch, then copy from it. A failed fetch starts nothing and says why. */
export async function copyFromDefault(root: string, id: string): Promise<{ ok: true; path: string; branch: string; base: string } | { ok: false; why: string }> {
  const named = await defaultBranchOf(root);
  if (!named.ok) return named;
  const fetched = await fetchDefault(root, named.branch);
  if (!fetched.ok) return fetched;
  const made = await makeCopyFrom(root, `refs/remotes/origin/${named.branch}`, id);
  if (made.ok) keepCopy({ path: made.path, branch: made.branch }, `Issue work on ${named.branch}`);
  return made;
}

/** Pathspecs that leave out the dependency links made for a copy (git ignores their folders, so they are not the work). */
function dependencyPathspecs(dir: string): string[] {
  return DEPENDENCY_FOLDERS.filter((name) => {
    try {
      return lstatSync(path.join(dir, name)).isSymbolicLink();
    } catch {
      return false;
    }
  }).map((name) => `:(exclude,top)${name}`);
}

const COMMIT_IDENTITY = ['-c', 'user.name=Codoptic helper', '-c', 'user.email=helper@codoptic.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

/**
 * Commits what a run left in its copy, asynchronously. Files whose names look like secrets, or that hold what looks like a
 * credential, are left out and named back. Same rules as worktreeManager.commitWorktree, without blocking the server.
 */
export async function commitCopy(dest: string, message: string): Promise<{ committed: boolean; excluded: ExcludedFile[]; problem?: string }> {
  const listed = await runGit(dest, ['status', '--porcelain', '-z', '--untracked-files=all', '--', '.', ...dependencyPathspecs(dest)], { timeoutMs: READ_TIMEOUT_MS });
  if (listed.error || listed.status !== 0) return { committed: false, excluded: [], problem: `Git could not list the changes in ${dest}: ${listed.error ?? short(listed.stderr)}` };
  const fields = listed.stdout.split('\0');
  const changed: string[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (!field || field.length < 4) continue;
    changed.push(field.slice(3));
    if (field[0] === 'R' || field[0] === 'C') index += 1; // the old path of a rename is not a file to stage
  }
  const files: string[] = [];
  const excluded: ExcludedFile[] = [];
  for (const file of changed) {
    if (AGENT_STATE_DIRS.some((own) => file.startsWith(own))) continue;
    if (isSecretFilePath(file)) excluded.push({ path: file, why: 'its name looks like a secret file' });
    else if (holdsCredential(path.join(dest, file))) excluded.push({ path: file, why: 'it holds what looks like a credential' });
    else files.push(file);
  }
  if (!files.length) return { committed: false, excluded };
  const added = await runGit(dest, ['add', '-A', '--', ...files], { timeoutMs: READ_TIMEOUT_MS });
  if (added.error || added.status !== 0) return { committed: false, excluded, problem: `Git refused the save in ${dest}: ${added.error ?? short(added.stderr)}` };
  const made = await runGit(dest, [...COMMIT_IDENTITY, 'commit', '-q', '--no-verify', '--only', '-m', message.slice(0, 200), '--', ...files], { timeoutMs: READ_TIMEOUT_MS });
  return made.status === 0 && !made.error
    ? { committed: true, excluded }
    : { committed: false, excluded, problem: `Git refused the save in ${dest}: ${made.error ?? short(made.stderr || made.stdout)}` };
}

/** Saves what each of the copy's runs leaves behind, when the run ends. Asynchronous: nothing blocks the signal handler. */
export function keepCopy(copy: { path: string; branch: string }, title: string): void {
  onRunSignal(({ run }) => {
    if (run.projectRoot !== copy.path || !hasEnded(run.state)) return;
    void commitCopy(copy.path, title).then(({ problem }) => {
      if (problem) console.error('[run copy] not saved', problem);
    });
  });
}
