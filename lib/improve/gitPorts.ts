/**
 * The git side of the loop: detached worktrees for the best version and for each try, all in the loop's own folder outside the
 * project. Commits are made in those worktrees only. The project's checked-out branch and files are never changed; the one
 * thing written to the repository is a branch name per kept change, so the person can review it.
 *
 * Commits use a fixed, non-personal identity, so no name or address of the person's machine enters the history.
 */
import { execFile } from 'node:child_process';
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
      await fs.rm(pathOf(name), { recursive: true, force: true });
      await git(projectRoot, ['worktree', 'add', '--detach', pathOf(name), commit]);
    },
    removeFolder: async (name) => {
      // Removes the worktree from git's list first, then the folder; a folder already gone is not an error.
      await git(projectRoot, ['worktree', 'remove', '--force', pathOf(name)]).catch(() => undefined);
      await fs.rm(pathOf(name), { recursive: true, force: true });
      await git(projectRoot, ['worktree', 'prune']).catch(() => undefined);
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
