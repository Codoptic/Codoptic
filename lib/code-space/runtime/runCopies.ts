import { spawnSync } from 'node:child_process';
import { onRunSignal } from './runSignals';
import { hasEnded } from './runIndex';
import { addWorktree, commitWorktree } from './worktreeManager';

/**
 * A second run in one project works in its own copy (a git worktree) on its own branch, so the two never write the same files.
 * What it leaves is committed to the branch each time one of its runs ends; the copy stays, so its conversation can go on.
 */
export interface RunCopy { path: string; branch: string }

export function makeRunCopy(root: string, now = Date.now()): { ok: true; copy: RunCopy } | { ok: false; why: string } {
  const id = `run-${now.toString(36)}`;
  const made = addWorktree(root, id);
  if (!made.ok) return { ok: false, why: `This project is busy, and a copy could not be made: ${made.output.split('\n').find((line) => line.trim())?.slice(0, 200) ?? 'git failed'} A copy needs a git repository with at least one commit.` };
  const branch = `codoptic/${id}`;
  const named = spawnSync('git', ['checkout', '-q', '-b', branch], { cwd: made.path, encoding: 'utf8' });
  return named.status === 0 ? { ok: true, copy: { path: made.path, branch } } : { ok: false, why: `The copy's branch could not be made: ${named.stderr.split('\n')[0]}` };
}

/** Saves what each of the copy's runs leaves behind. */
export function keepRunCopy(copy: RunCopy, title: string): void {
  onRunSignal(({ run }) => {
    if (run.projectRoot !== copy.path || !hasEnded(run.state)) return;
    const { problem } = commitWorktree(copy.path, title);
    if (problem) console.error('[run copy] not saved', problem);
  });
}
