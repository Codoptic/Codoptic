import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

/** A helper's own folder, as it was saved: the worktree, its id, and the commit it started from. */
export interface HelperFolder {
  id: string;
  path: string;
  startCommit?: string;
}

const git = (cwd: string, args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * Why a helper's folder cannot be carried on, or undefined when it can: it must still exist, be a worktree of this repository,
 * and be on the commit it started from or a later one.
 */
export function folderProblem(repo: string, folder: HelperFolder): string | undefined {
  if (!existsSync(folder.path)) return `its folder ${folder.path} is gone`;
  const commonDir = (cwd: string): string | undefined => {
    try {
      return realpathSync(path.resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir']).trim()));
    } catch {
      return undefined;
    }
  };
  const mine = commonDir(folder.path);
  if (!mine || mine !== commonDir(repo)) return `${folder.path} is not a worktree of this repository`;
  if (folder.startCommit) {
    try {
      git(folder.path, ['merge-base', '--is-ancestor', folder.startCommit, 'HEAD']);
    } catch {
      return `${folder.path} is not on the commit it started from or a later one`;
    }
  }
  return undefined;
}

/** What is changed in a helper's folder and not yet on a branch, said to the helper before it goes on. Reads only. */
export function folderChangesNote(folder: HelperFolder): string {
  try {
    const files = git(folder.path, ['status', '--porcelain']).split('\n').map((line) => line.slice(3).trim()).filter(Boolean);
    return files.length
      ? `Your folder holds these changes, not yet on a branch: ${files.slice(0, 40).join(', ')}${files.length > 40 ? ', ...' : ''}. Check them before you go on.`
      : 'Your folder holds no changes yet.';
  } catch {
    return 'Your folder could not be read, so check its state before you repeat any change.';
  }
}

/** The commit a new folder starts from, or undefined when git cannot say. */
export function startCommitOf(folder: string): string | undefined {
  try {
    return git(folder, ['rev-parse', 'HEAD']).trim() || undefined;
  } catch {
    return undefined;
  }
}
