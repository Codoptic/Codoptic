/**
 * The git side of the loop: detached worktrees for the best version and for each try, all in the loop's own folder outside the
 * project. Commits are made in those worktrees only. The project's checked-out branch and files are never changed; the one
 * thing written to the repository is a branch name per kept change, so the person can review it.
 *
 * Commits use a fixed, non-personal identity, so no name or address of the person's machine enters the history.
 */
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { LoopPorts } from './loop';

const run = promisify(execFile);
const IDENTITY = ['-c', 'user.name=Codoptic improve', '-c', 'user.email=improve@codoptic.invalid', '-c', 'commit.gpgsign=false'];

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

/** Folders of installed packages. Git ignores them, so a new try has none and the measure and checks cannot run. */
const DEPENDENCY_FOLDERS = ['node_modules', '.venv', 'venv', 'vendor'];

/**
 * Gives a try its own copy of the project's installed packages. A copy, not a link: a package a try installs (or a build
 * writes) would otherwise land in the person's own folder. On macOS the copy shares its blocks until a file changes
 * (clonefile), so it costs little disk. Only folders git ignores are copied: a tracked one is in the try already.
 * Never a blocking copy: a big node_modules takes many seconds, and the whole app would stand still each round.
 */
export async function copyDependencyFolders(projectRoot: string, folder: string): Promise<string[]> {
  const copied: string[] = [];
  for (const name of DEPENDENCY_FOLDERS) {
    const source = path.join(projectRoot, name);
    const target = path.join(folder, name);
    if (existsSync(target) || !existsSync(source) || !statSync(source).isDirectory()) continue;
    if (!(await run('git', ['check-ignore', '-q', `${name}/`], { cwd: projectRoot }).then(() => true, () => false))) continue;
    const args = process.platform === 'darwin' ? ['-cR', source, target] : ['-R', '--reflink=auto', source, target];
    if (await run('cp', args, { maxBuffer: 16 * 1024 * 1024 }).then(() => true, () => false)) copied.push(name);
  }
  return copied;
}

/**
 * Checks that a run can start from the project's last commit: a git project, the top of its own repository, with a commit.
 * Throws with words the person can act on. Returns how many files have changes that the run will not include.
 */
export function startPoint(projectRoot: string): { uncommitted: number } {
  const sh = (args: string[]) => spawnSync('git', args, { cwd: projectRoot, encoding: 'utf8' });
  if (sh(['rev-parse', '--is-inside-work-tree']).stdout?.trim() !== 'true') {
    throw new Error('This folder is not a git project, so an improve run cannot start from a commit. Make it a git project with a first commit, then start again.');
  }
  const top = sh(['rev-parse', '--show-toplevel']).stdout?.trim() ?? '';
  if (!top || realpathSync(top) !== realpathSync(projectRoot)) {
    throw new Error('This folder is inside a bigger git project. An improve run works on a whole project: start it from the top folder of the git project.');
  }
  if (sh(['rev-parse', '--verify', '-q', 'HEAD']).status !== 0) {
    throw new Error('The project has no commit yet, so there is nothing to start from. Commit the project once, then start again.');
  }
  const changed = (sh(['status', '--porcelain', '--untracked-files=all']).stdout ?? '').split('\n').filter(Boolean).length;
  return { uncommitted: changed };
}

/** The folder ports. The loop's agent, measure, checks and checker are supplied by the caller. */
export function gitFolderPorts(options: { projectRoot: string; folderRoot: string; now?: () => number }): Pick<
  LoopPorts,
  'pathOf' | 'head' | 'makeFolder' | 'removeFolder' | 'moveFolder' | 'changedFiles' | 'diffText' | 'commitFolder' | 'nameBranch' | 'now'
> {
  const { projectRoot, folderRoot } = options;
  const pathOf = (name: string) => {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(`Not a loop folder name: ${name}`);
    return path.join(folderRoot, name);
  };
  return {
    pathOf,
    now: options.now ?? (() => Date.now()),
    head: () => git(projectRoot, ['rev-parse', 'HEAD']),
    makeFolder: async (name, commit) => {
      await fs.mkdir(folderRoot, { recursive: true, mode: 0o700 });
      // Git may still list this path, with its folder or without: only this path's registration is cleared, not other worktrees'.
      await git(projectRoot, ['worktree', 'remove', '--force', pathOf(name)]).catch(() => undefined);
      await fs.rm(pathOf(name), { recursive: true, force: true });
      await git(projectRoot, ['worktree', 'add', '--detach', pathOf(name), commit]);
      await copyDependencyFolders(projectRoot, pathOf(name));
    },
    removeFolder: async (name) => {
      // Removes this worktree from git's list, then its folder; a folder already gone is not an error. Never a prune: that would
      // clear the registrations of other worktrees too.
      await git(projectRoot, ['worktree', 'remove', '--force', pathOf(name)]).catch(() => undefined);
      await fs.rm(pathOf(name), { recursive: true, force: true });
    },
    moveFolder: async (name, commit) => {
      await git(pathOf(name), ['reset', '--hard', commit]);
      await git(pathOf(name), ['clean', '-fd']);
    },
    changedFiles: async (folder, fromCommit) => {
      await git(folder, ['add', '-A']);
      const out = await git(folder, ['diff', '--cached', '--name-only', fromCommit]);
      return out ? out.split('\n').sort() : [];
    },
    diffText: async (folder, fromCommit) => {
      await git(folder, ['add', '-A']);
      return git(folder, ['diff', '--cached', fromCommit]);
    },
    commitFolder: async (folder, message) => {
      await git(folder, ['add', '-A']);
      const staged = await git(folder, ['diff', '--cached', '--name-only']);
      if (!staged) return null;
      await git(folder, [...IDENTITY, 'commit', '-m', message]);
      return git(folder, ['rev-parse', 'HEAD']);
    },
    nameBranch: async (branch, commit) => {
      await git(projectRoot, ['branch', '-f', branch, commit]);
    },
  };
}
