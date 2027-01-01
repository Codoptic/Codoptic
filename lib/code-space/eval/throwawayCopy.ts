import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs, rmSync } from 'node:fs';
import path from 'node:path';
import { projectStateBase } from '../projectStateDir';
import { addWorktree, removeWorktree } from '../runtime/worktreeManager';
import { EVAL_DIR } from './caseStore';

/**
 * Runs one attempt in a throwaway copy of the project, as the best-of tries do: a git worktree of the last commit, detached, so
 * no branch is made and the person's own files and status are not touched. The copy is removed afterwards, also when the attempt
 * throws. A skill test with no project files gets an empty folder in the state folder instead.
 */
export async function inThrowawayCopy<T>(projectRoot: string | null, attempt: (dir: string) => Promise<T>): Promise<T> {
  if (projectRoot === null) {
    const base = path.join(projectStateBase(), 'eval-copies');
    await fs.mkdir(base, { recursive: true, mode: 0o700 });
    const dir = await fs.mkdtemp(path.join(base, 'empty-'));
    try {
      return await attempt(dir);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
  const id = `eval-${randomBytes(6).toString('hex')}`;
  const made = addWorktree(projectRoot, id);
  if (!made.ok) throw new Error(`The throwaway copy could not be made: ${made.output.trim().split('\n').at(-1) ?? 'git failed'}`);
  hideEvalCases(made.path);
  try {
    return await attempt(made.path);
  } finally {
    removeWorktree(projectRoot, id);
    await fs.rm(made.path, { recursive: true, force: true }).catch(() => undefined);
    spawnSync('git', ['worktree', 'prune'], { cwd: projectRoot });
  }
}

/**
 * B7: the saved examples are committed with the project, so a copy would show the expected answers. The folder is removed from
 * the copy and its tracked files are marked skip-worktree in the copy's own index, so git status and git diff show no change.
 * `git show HEAD:` still reaches a committed file: a worktree cannot hide history, and the report says so.
 */
export function hideEvalCases(copy: string): void {
  const listed = spawnSync('git', ['ls-files', '-z', '--', EVAL_DIR], { cwd: copy, encoding: 'utf8' });
  const files = (listed.stdout ?? '').split('\0').filter(Boolean);
  if (files.length) spawnSync('git', ['update-index', '--skip-worktree', '--', ...files], { cwd: copy });
  rmSync(path.join(copy, EVAL_DIR), { recursive: true, force: true });
}
