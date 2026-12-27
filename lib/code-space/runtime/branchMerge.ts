import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hardenGitArgs, HARDENED_GIT_ENV } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';
import { sweepCopies } from './worktreeCleanup';

export interface ConflictBlock { current: string; base: string; incoming: string }
export interface ConflictFile { path: string; blocks: ConflictBlock[]; blockCount: number }

export type MergeOutcome =
  | { status: 'merged'; files: string[]; swept: string[] }
  | { status: 'up_to_date' }
  | { status: 'refused'; why: string }
  | { status: 'conflict'; files: ConflictFile[]; kept: boolean };

const SIDE_LINES = 25;
const CONFLICT_MARKER = /^(<{7}|={7}|>{7})(\s|$)/gm;

function markerCount(text: string): number {
  return (text.match(CONFLICT_MARKER) ?? []).length;
}

/** Marker lines in a file beyond what either side already has, so a file that legitimately quotes markers is not held. */
function markerExcess(root: string, file: string): number {
  let working = 0;
  try {
    working = markerCount(readFileSync(path.join(root, file), 'utf8'));
  } catch {
    return 0;
  }
  const side = (ref: string) => markerCount(git(root, ['show', `${ref}:${file}`]).stdout ?? '');
  return working - Math.max(side('HEAD'), side('MERGE_HEAD'));
}

function git(root: string, args: string[]) {
  return spawnSync('git', hardenGitArgs(['-C', root, ...args]), { encoding: 'utf8', env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV), maxBuffer: 16 * 1024 * 1024 });
}

/**
 * The sides of each conflict block in a file with conflict markers, first few blocks only. A diff3 view also carries the
 * common ancestor (the `|||||||` section) of each hunk, so the agent sees what both sides changed from.
 */
export function conflictBlocks(text: string): { blocks: ConflictBlock[]; count: number } {
  const blocks: ConflictBlock[] = [];
  let count = 0;
  let mode: 'none' | 'current' | 'base' | 'incoming' = 'none';
  let current: string[] = [];
  let base: string[] = [];
  let incoming: string[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('<<<<<<< ')) { mode = 'current'; current = []; base = []; incoming = []; count += 1; }
    else if ((line === '|||||||' || line.startsWith('||||||| ')) && mode === 'current') mode = 'base';
    else if (line === '=======' && (mode === 'current' || mode === 'base')) mode = 'incoming';
    else if (line.startsWith('>>>>>>> ') && mode === 'incoming') {
      if (blocks.length < 3) blocks.push({ current: current.slice(0, SIDE_LINES).join('\n'), base: base.slice(0, SIDE_LINES).join('\n'), incoming: incoming.slice(0, SIDE_LINES).join('\n') });
      mode = 'none';
    } else if (mode === 'current') current.push(line);
    else if (mode === 'base') base.push(line);
    else if (mode === 'incoming') incoming.push(line);
  }
  return { blocks, count };
}

/**
 * One file's conflicts, rebuilt from git's stage entries (base, ours, theirs) in the index, with diff3 markers. The working
 * copy is not read, so an edit the agent has made does not change what the conflict is reported as.
 */
function conflictFile(root: string, file: string): ConflictFile {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-merge-'));
  try {
    // Stage 2 is ours, 1 the common ancestor, 3 theirs. A missing stage (added or deleted on one side) is an empty file.
    const sides = [2, 1, 3].map((stage, index) => {
      const shown = git(root, ['show', `:${stage}:${file}`]);
      const name = path.join(dir, `side-${index}`);
      writeFileSync(name, shown.status === 0 ? shown.stdout : '');
      return name;
    });
    const merged = spawnSync('git', hardenGitArgs(['merge-file', '-p', '--diff3', '-L', 'current', '-L', 'base', '-L', 'incoming', ...sides]), {
      encoding: 'utf8',
      env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV),
      maxBuffer: 16 * 1024 * 1024,
    });
    const { blocks, count } = conflictBlocks(merged.stdout ?? '');
    return { path: file, blocks, blockCount: count };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function unmergedFiles(root: string): string[] {
  return (git(root, ['diff', '--name-only', '--diff-filter=U']).stdout ?? '').split('\n').filter(Boolean);
}

function conflictedFiles(root: string): ConflictFile[] {
  return unmergedFiles(root).map((file) => conflictFile(root, file));
}

/** Whether a merge is open in the project: git's own record of it, not a guess from the files. */
export function mergeInProgress(root: string): boolean {
  return git(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0;
}

/** Every path the incoming side changes, and the conflicted ones. These are the only paths a merge may commit. */
export function mergeTouchedPaths(root: string): string[] {
  const incoming = (git(root, ['diff', '--name-only', 'HEAD...MERGE_HEAD']).stdout ?? '').split('\n').filter(Boolean);
  return [...new Set([...incoming, ...unmergedFiles(root)])];
}

/** The open merge's conflicts, with both sides and the common ancestor of each hunk. */
export function mergeStatus(root: string): { open: boolean; files: ConflictFile[] } {
  if (!mergeInProgress(root)) return { open: false, files: [] };
  return { open: true, files: conflictedFiles(root) };
}

/**
 * Whether the merge is settled: git's index holds no unmerged entry, and no touched file still has conflict markers in its
 * working copy. The index is the authority; the text check catches a marker that was typed back in after `git add`.
 */
export function mergeSettlement(root: string, touched: string[]): { unresolved: string[]; markers: string[] } {
  const unresolved = unmergedFiles(root);
  const markers = touched.filter((file) => markerExcess(root, file) > 0);
  return { unresolved, markers };
}

/**
 * Changes in tracked files outside the merge. They are the person's own work, so a continue or an abort refuses while
 * any exist rather than commit or discard them.
 */
export function uncommittedOutsideMerge(root: string, touched: string[]): string[] {
  const lines = (git(root, ['status', '--porcelain', '--untracked-files=no']).stdout ?? '').split('\n').filter(Boolean);
  return lines
    .map((line) => line.slice(3).split(' -> ').pop() ?? '')
    .filter((file) => file && !touched.includes(file));
}

const SETTLE_INSTRUCTIONS = 'Edit each file to settle its conflict markers, then call merge_state with action continue.';

export type ContinueOutcome =
  | { ok: true; commit: string }
  | { ok: false; reason: string };

/**
 * Commits an open merge once it is settled and the checks pass. Only the merge's own paths are staged, so the person's
 * other work is never committed; a commit hook that refuses leaves the merge open to fix.
 */
export async function continueMerge(root: string, checks: () => Promise<{ ok: boolean; output: string }> | { ok: boolean; output: string }): Promise<ContinueOutcome> {
  if (!mergeInProgress(root)) return { ok: false, reason: 'No merge is open in this project.' };
  const touched = mergeTouchedPaths(root);
  const personal = uncommittedOutsideMerge(root, touched);
  if (personal.length) return { ok: false, reason: `Your uncommitted changes in ${personal.join(', ')} are not part of this merge, so nothing was committed. Commit or put them aside first.` };
  // A conflicted file the agent has finished (no marker of its own left) is marked resolved, as `git add` does.
  const finished = unmergedFiles(root).filter((file) => markerExcess(root, file) <= 0);
  if (finished.length) git(root, ['add', '--', ...finished]);
  const settled = mergeSettlement(root, touched);
  if (settled.unresolved.length) return { ok: false, reason: `These files still have conflicts: ${settled.unresolved.join(', ')}. ${SETTLE_INSTRUCTIONS}` };
  if (settled.markers.length) return { ok: false, reason: `These files still have conflict markers: ${settled.markers.join(', ')}. Remove them. ${SETTLE_INSTRUCTIONS}` };
  const verified = await checks();
  if (!verified.ok) return { ok: false, reason: `The checks fail on the merged files, so the merge is still open. Fix them and call merge_state with action continue again.\n${verified.output}` };
  if (touched.length) git(root, ['add', '-A', '--', ...touched]);
  const identity = ['user.name', 'user.email'].every((key) => (git(root, ['config', '--get', key]).stdout ?? '').trim().length > 0)
    ? []
    : ['-c', 'user.name=Codoptic', '-c', 'user.email=run@codoptic.invalid'];
  const committed = spawnSync('git', hardenGitArgs(['-C', root, ...identity, 'commit', '--no-edit']), { encoding: 'utf8', env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV) });
  if (committed.status !== 0) return { ok: false, reason: `The commit was refused, so the merge is still open: ${(committed.stderr || committed.stdout || '').split('\n').find(Boolean) ?? 'no reason given'}` };
  return { ok: true, commit: (git(root, ['rev-parse', '--short', 'HEAD']).stdout ?? '').trim() };
}

/**
 * Ends an open merge and puts the branch back as it was before the merge. Refuses while the person has changes outside the
 * merge, because aborting would reset them too.
 */
export function abortMerge(root: string): { ok: true } | { ok: false; reason: string } {
  if (!mergeInProgress(root)) return { ok: false, reason: 'No merge is open in this project.' };
  const personal = uncommittedOutsideMerge(root, mergeTouchedPaths(root));
  if (personal.length) return { ok: false, reason: `Your uncommitted changes in ${personal.join(', ')} are not part of this merge, so nothing was aborted. Commit or put them aside first.` };
  const aborted = git(root, ['merge', '--abort']);
  return aborted.status === 0 ? { ok: true } : { ok: false, reason: `The merge could not be aborted: ${(aborted.stderr || '').split('\n')[0]}` };
}

/**
 * Brings `branch` into the checked-out branch with a merge commit (--no-ff). Refuses on a dirty tree, an unknown branch or a
 * merge already under way. A conflict is aborted and reported with both sides, unless `resolve` keeps the merge open so the
 * agent can finish it. Copies that are now merged or changed nothing are swept afterwards.
 */
export function mergeBranch(root: string, branch: string, options: { resolve?: boolean; inUse?: ReadonlySet<string> } = {}): MergeOutcome {
  if (!branch || branch.startsWith('-') || git(root, ['check-ref-format', '--branch', branch]).status !== 0) return { status: 'refused', why: 'That is not a valid branch name.' };
  if (git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).status !== 0) return { status: 'refused', why: `There is no local branch called ${branch}.` };
  if (mergeInProgress(root)) {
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
