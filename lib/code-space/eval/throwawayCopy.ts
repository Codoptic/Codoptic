import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRepositoryTop } from '../runtime/worktreeManager';
import { EVAL_DIR } from './caseStore';
import { unsavedPatch } from './unsaved';
import { forgetCopy, recordCopy } from './copyLedger';

/**
 * Runs one attempt in a throwaway copy of the project. The copy is a repository of its own, not a worktree of the project: it holds
 * the files of the project's last commit, made into one commit of its own, so its git commands cannot reach the project's history,
 * branches or objects. The saved examples are left out before that commit, so neither the files nor the history show the expected
 * answers (B7). The copy sits in copiesFolder().
 * Removed afterwards, also when the attempt throws. A skill test with no project files gets an empty folder instead.
 */
export async function inThrowawayCopy<T>(projectRoot: string | null, attempt: (dir: string) => Promise<T>, options: { withUnsaved?: boolean } = {}): Promise<T> {
  await fs.mkdir(copiesFolder(), { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(copiesFolder(), 'copy-'));
  const entry = { kind: 'folder' as const, path: dir };
  await recordCopy(entry); // B11: a crash leaves this entry, and the next start removes the folder.
  try {
    if (projectRoot !== null) {
      const made = makeOwnRepository(projectRoot, dir, options);
      if (!made.ok) throw new Error(`The throwaway copy could not be made: ${made.output}`);
    }
    return await attempt(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await forgetCopy(entry);
  }
}

/**
 * Where the copies are. Not the system's temporary folder: pathGuard.ts refuses it to the file tools, so an agent could run commands
 * there but not make a file. Not Codoptic's state folder: the sandbox closes that to commands. A cache folder is open to both.
 */
const copiesFolder = (): string => path.join(os.homedir(), '.cache', 'codoptic', 'comparisons');

/** Git with a fixed identity and no hooks, for the copy's own repository only. */
const COPY_GIT = ['-c', 'user.name=Codoptic comparison', '-c', 'user.email=comparison@codoptic.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

/** Folders of installed dependencies: linked into the copy, so tests can run, and hidden from its status. */
const DEPENDENCY_FOLDERS = ['node_modules', '.venv', 'venv', 'vendor'];

/**
 * Builds the copy as a repository of its own: the last commit's files (read from the project, never written to), the saved examples
 * removed, one commit, then the person's tracked unsaved changes as a patch when asked for (B8).
 */
export function makeOwnRepository(projectRoot: string, dir: string, options: { withUnsaved?: boolean } = {}): { ok: true } | { ok: false; output: string } {
  // A project folder inside a larger repository would copy the wrong root.
  if (!isRepositoryTop(projectRoot)) return { ok: false, output: 'The project folder is not the top of a git repository.' };
  const archive = spawnSync('git', ['archive', '--format=tar', 'HEAD'], { cwd: projectRoot, maxBuffer: 512 * 1024 * 1024 });
  if (archive.status !== 0) return { ok: false, output: archive.stderr?.toString().trim() || 'git archive failed' };
  const untar = spawnSync('tar', ['-x', '-C', dir], { input: archive.stdout });
  if (untar.status !== 0) return { ok: false, output: 'The files of the last commit could not be unpacked.' };
  // B7: the examples are taken out before the copy's one commit, so its history has no copy of them either.
  rmSync(path.join(dir, EVAL_DIR), { recursive: true, force: true });
  const run = (args: string[]) => spawnSync('git', [...COPY_GIT, ...args], { cwd: dir, encoding: 'utf8' });
  // An empty template: no hook samples, so nothing in the copy runs a hook.
  if (run(['init', '-q', '--template=']).status !== 0) return { ok: false, output: 'git init failed in the copy.' };
  run(['add', '-A']);
  if (run(['commit', '-q', '--no-verify', '-m', 'Comparison copy']).status !== 0) return { ok: false, output: 'The copy could not be committed.' };
  // B8: the person's tracked unsaved changes are applied on top, uncommitted. A patch that does not fit leaves the copy as the commit.
  if (options.withUnsaved) {
    const patch = unsavedPatch(projectRoot);
    if (patch) spawnSync('git', ['apply', '--whitespace=nowarn'], { cwd: dir, input: patch, encoding: 'utf8' });
  }
  linkDependencies(projectRoot, dir);
  return { ok: true };
}

/**
 * Links installed dependencies from the project into the copy. Only folders git ignores in the project, so tracked ones are not
 * replaced. A link is hidden from the copy's status through its own exclude file. Writes through the link land in the project,
 * which the sandbox refuses for a command run in the copy.
 */
function linkDependencies(projectRoot: string, dir: string): void {
  for (const name of DEPENDENCY_FOLDERS) {
    const source = path.join(projectRoot, name);
    const target = path.join(dir, name);
    try {
      if (existsSync(target) || !lstatSync(source).isDirectory()) continue;
      if (spawnSync('git', ['check-ignore', '-q', `${name}/`], { cwd: projectRoot }).status !== 0) continue;
      symlinkSync(source, target, 'dir');
      mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
      appendFileSync(path.join(dir, '.git', 'info', 'exclude'), `/${name}\n`);
    } catch {
      // Without the folder there is nothing to link; a command that needs it is told by its own output.
    }
  }
}

/**
 * B7: kept for the saved-example check. The examples are no longer in the copy at all: makeOwnRepository removes them before the
 * copy's commit, so this only removes any folder left at the examples' path.
 */
export function hideEvalCases(copy: string): void {
  rmSync(path.join(copy, EVAL_DIR), { recursive: true, force: true });
}
