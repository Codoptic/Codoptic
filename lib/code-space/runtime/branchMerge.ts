import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { hardenGitArgs, HARDENED_GIT_ENV } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';
import { sweepCopies } from './worktreeCleanup';

export interface ConflictBlock { current: string; incoming: string }
export interface ConflictFile { path: string; blocks: ConflictBlock[]; blockCount: number }

export type MergeOutcome =
  | { status: 'merged'; files: string[]; swept: string[] }
  | { status: 'up_to_date' }
  | { status: 'refused'; why: string }
  | { status: 'conflict'; files: ConflictFile[]; kept: boolean };

const SIDE_LINES = 25;

function git(root: string, args: string[]) {
  return spawnSync('git', hardenGitArgs(['-C', root, ...args]), { encoding: 'utf8', env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV), maxBuffer: 16 * 1024 * 1024 });
}

/** The two sides of each conflict block in a file that holds conflict markers, first few blocks only. */
export function conflictBlocks(text: string): { blocks: ConflictBlock[]; count: number } {
  const blocks: ConflictBlock[] = [];
  let count = 0;
  let mode: 'none' | 'current' | 'incoming' = 'none';
  let current: string[] = [];
  let incoming: string[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('<<<<<<< ')) { mode = 'current'; current = []; incoming = []; count += 1; }
    else if (line === '=======' && mode === 'current') mode = 'incoming';
    else if (line.startsWith('>>>>>>> ') && mode === 'incoming') {
      if (blocks.length < 3) blocks.push({ current: current.slice(0, SIDE_LINES).join('\n'), incoming: incoming.slice(0, SIDE_LINES).join('\n') });
      mode = 'none';
    } else if (mode === 'current') current.push(line);
    else if (mode === 'incoming') incoming.push(line);
  }
  return { blocks, count };
}

function conflictedFiles(root: string): ConflictFile[] {
  const listed = git(root, ['diff', '--name-only', '--diff-filter=U']).stdout ?? '';
  return listed.split('\n').filter(Boolean).map((file) => {
    let text = '';
    try {
      text = readFileSync(path.join(root, file), 'utf8');
    } catch {
      text = '';
    }
    const { blocks, count } = conflictBlocks(text);
    return { path: file, blocks, blockCount: count };
  });
}

/**
 * Brings `branch` into the checked-out branch with a merge commit (--no-ff). Refuses on a dirty tree, an unknown branch or a
 * merge already under way. A conflict is aborted and reported with both sides, unless `resolve` keeps the merge open so the
 * agent can finish it. Copies that are now merged or changed nothing are swept afterwards.
 */
export function mergeBranch(root: string, branch: string, options: { resolve?: boolean; inUse?: ReadonlySet<string> } = {}): MergeOutcome {
  if (!branch || branch.startsWith('-') || git(root, ['check-ref-format', '--branch', branch]).status !== 0) return { status: 'refused', why: 'That is not a valid branch name.' };
  if (git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).status !== 0) return { status: 'refused', why: `There is no local branch called ${branch}.` };
  if (git(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0) {
    return { status: 'refused', why: 'A merge is already unfinished in this project. Finish it or abort it first.' };
  }
  const dirty = git(root, ['status', '--porcelain']).stdout?.trim();
  if (dirty) return { status: 'refused', why: `The project has changes that are not committed, so nothing was merged. Commit or undo them first:\n${dirty.split('\n').slice(0, 10).join('\n')}` };
  const merged = git(root, ['merge', '--no-ff', '--no-edit', '-m', `Merge ${branch}`, branch]);
  if (merged.status === 0) {
    if (/Already up to date/.test(merged.stdout ?? '')) return { status: 'up_to_date' };
    const files = (git(root, ['diff', '--name-only', 'ORIG_HEAD', 'HEAD']).stdout ?? '').split('\n').filter(Boolean);
    return { status: 'merged', files, swept: sweepCopies(root, options.inUse).removed };
  }
  const files = conflictedFiles(root);
  if (!files.length) {
    git(root, ['merge', '--abort']);
    return { status: 'refused', why: `The merge did not start: ${(merged.stderr || merged.stdout || '').split('\n')[0]}` };
  }
  if (options.resolve) return { status: 'conflict', files, kept: true };
  git(root, ['merge', '--abort']);
  return { status: 'conflict', files, kept: false };
}
