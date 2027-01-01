import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { abortMerge, continueMerge, uncommittedOutsideMerge } from './branchMerge';
import { copyIdFor, copyRecordFor, currentBranch, markCopyMerged, openCopyMergeRoot, copyMergeId } from './sessionCopy';
import { removeWorktree, worktreePath } from './worktreeManager';
import { gitIn, leftoverMarkers, unmergedPaths, viewOf, type ConflictFileView } from './mergeFiles';

/**
 * The open merge or rebase a conflict screen works on: in the project's own folder, or in the copy's scratch folder when a
 * copy's merge was held open for the screen. Continue and cancel act on that same folder, so nothing else is touched.
 */

export type Operation = 'merge' | 'rebase' | null;
export type Checks = () => Promise<{ ok: boolean; output: string }> | { ok: boolean; output: string };

const MARKER = /^(<{7}|={7}|>{7})(\s|$)/m;

/** Whether a merge or a rebase is open in the folder. Git's own record of it, per worktree. */
export function operationIn(root: string): Operation {
  // Not a git folder: git prints nothing, and an empty path must not resolve to the folder itself (which always exists).
  const at = (name: string): string | null => {
    const printed = (gitIn(root, ['rev-parse', '--git-path', name]).stdout ?? '').trim();
    return printed ? path.resolve(root, printed) : null;
  };
  const present = (name: string) => {
    const where = at(name);
    return where !== null && existsSync(where);
  };
  if (present('MERGE_HEAD')) return 'merge';
  if (present('rebase-merge') || present('rebase-apply')) return 'rebase';
  return null;
}

/** The paths the rebase's current commit changes, plus the conflicted ones: the only paths its continue may commit. */
function rebaseTouched(root: string): string[] {
  const picked = (gitIn(root, ['diff', '--name-only', 'REBASE_HEAD^', 'REBASE_HEAD']).stdout ?? '').split('\n').filter(Boolean);
  return [...new Set([...picked, ...unmergedPaths(root)])];
}

/** The name of the branch the incoming side comes from, or a plain word when git cannot name it. */
export function incomingName(root: string): string {
  const name = (gitIn(root, ['for-each-ref', '--points-at', 'MERGE_HEAD', '--format=%(refname:short)', 'refs/heads']).stdout ?? '').split('\n').find(Boolean);
  return name ?? 'the incoming change';
}

/** The copy's folder that has a merge or rebase open, in the order the screen looks: its merge scratch, then its queue folder, then its own folder. */
export function copyWorkRoot(root: string, sessionId: string): string | undefined {
  const candidates = [copyMergeId(sessionId), `queue-${copyIdFor(sessionId)}`, copyIdFor(sessionId)].map((id) => worktreePath(root, id));
  return candidates.find((folder) => existsSync(folder) && operationIn(folder) !== null);
}

/** The screen's view of the open operation: what it is, the names of both sides, and each conflicted file. */
export function screenStateOf(workRoot: string, labels?: { ours: string; theirs: string }): { operation: Operation; labels: { ours: string; theirs: string }; files: ConflictFileView[] } {
  const operation = operationIn(workRoot);
  const shown = labels ?? { ours: currentBranch(workRoot) ?? 'your folder', theirs: incomingName(workRoot) };
  if (!operation) return { operation: null, labels: shown, files: [] };
  return { operation, labels: shown, files: unmergedPaths(workRoot).map((file) => viewOf(workRoot, file, shown)) };
}

function hasMarkers(root: string, file: string): boolean {
  try {
    return MARKER.test(readFileSync(path.join(root, file), 'utf8'));
  } catch {
    return false;
  }
}

/**
 * Commits a settled rebase step or merge. The project's checks run first, on the files; a conflict left, or a marker left in
 * a file, holds it open with the reason. A merge is committed as before (continueMerge); a rebase goes on to its next commit.
 */
export async function continueOperation(root: string, checks: Checks, own: string[] = []): Promise<{ ok: true; done: boolean; commit?: string; note?: string } | { ok: false; reason: string }> {
  const operation = operationIn(root);
  if (!operation) return { ok: false, reason: 'No merge or rebase is open here.' };
  // A file that was changed but is no longer in conflict may still hold markers the merge did not write: that is refused.
  const open = new Set(unmergedPaths(root));
  const changed = (gitIn(root, ['diff', '--name-only', 'HEAD']).stdout ?? '').split('\n').filter((file) => file && !open.has(file));
  const leftover = changed.filter((file) => leftoverMarkers(root, file));
  if (leftover.length) return { ok: false, reason: `${leftover.join(', ')} still has conflict markers in it. Remove them, then finish again.` };
  if (operation === 'merge') {
    const made = await continueMerge(root, checks, own);
    return made.ok ? { ok: true, done: true, commit: made.commit } : made;
  }
  const personal = uncommittedOutsideMerge(root, rebaseTouched(root));
  if (personal.length) return { ok: false, reason: `Your uncommitted changes in ${personal.join(', ')} are not part of this rebase, so nothing was continued. Leave them as they are and tell the person.` };
  const finished = unmergedPaths(root).filter((file) => !hasMarkers(root, file));
  if (finished.length) gitIn(root, ['add', '--', ...finished]);
  const left = unmergedPaths(root);
  if (left.length) return { ok: false, reason: `These files still have conflicts: ${left.join(', ')}.` };
  const verified = await checks();
  if (!verified.ok) return { ok: false, reason: `The checks fail on the files, so the rebase is still open. Fix them and continue again.\n${verified.output}` };
  // The person's own identity when git has one; a stand-in only where none is set, as the merge commit does.
  const named = ['user.name', 'user.email'].every((key) => (gitIn(root, ['config', '--get', key]).stdout ?? '').trim().length > 0);
  const identity = named ? [] : ['-c', 'user.name=Codoptic', '-c', 'user.email=run@codoptic.invalid'];
  const next = gitIn(root, [...identity, 'rebase', '--continue'], { GIT_EDITOR: 'true' });
  if (next.status === 0) return { ok: true, done: operationIn(root) === null };
  if (unmergedPaths(root).length) return { ok: true, done: false, note: 'The next commit of the rebase conflicts too. Settle it on this screen.' };
  return { ok: false, reason: `The rebase could not go on: ${(next.stderr || next.stdout || '').split('\n').find(Boolean) ?? 'git refused it'}` };
}

/** Ends the open merge or rebase and puts the folder back as it was before it. Refuses while the person has changes outside it. */
export function cancelOperation(root: string): { ok: true } | { ok: false; reason: string } {
  const operation = operationIn(root);
  if (!operation) return { ok: false, reason: 'No merge or rebase is open here.' };
  if (operation === 'merge') return abortMerge(root);
  const personal = uncommittedOutsideMerge(root, rebaseTouched(root));
  if (personal.length) return { ok: false, reason: `Uncommitted changes in ${personal.join(', ')} are not part of this rebase and could be lost, so nothing was cancelled. Leave them as they are and tell the person.` };
  const aborted = gitIn(root, ['rebase', '--abort']);
  return aborted.status === 0 ? { ok: true } : { ok: false, reason: `The rebase could not be cancelled: ${(aborted.stderr || '').split('\n')[0]}` };
}

/**
 * Finishes a copy's merge that was held for the screen: commits it in the scratch folder, moves the project's branch to it
 * (fast-forward only, so nothing of the person's is overwritten), then removes the scratch. A refusal leaves the folder as it was.
 */
export async function finishCopyMerge(root: string, sessionId: string, checks: Checks): Promise<{ ok: true; merged: string; into: string } | { ok: false; reason: string }> {
  const scratch = openCopyMergeRoot(root, sessionId);
  const record = copyRecordFor(root, sessionId);
  if (!scratch || !record?.from) return { ok: false, reason: 'No merge of this copy is open.' };
  const made = await continueMerge(scratch, checks, []);
  if (!made.ok) return made;
  const tip = (gitIn(scratch, ['rev-parse', 'HEAD']).stdout ?? '').trim();
  if (currentBranch(root) !== record.from) return { ok: false, reason: `The project folder is on ${currentBranch(root) ?? 'no branch'}. Switch it to ${record.from}, then finish the merge.` };
  const brought = gitIn(root, ['merge', '--ff-only', '-q', tip]);
  if (brought.status !== 0) return { ok: false, reason: `A local change would be overwritten by this merge, so nothing was changed. ${(brought.stderr || '').split('\n')[0]}` };
  removeWorktree(root, copyMergeId(sessionId));
  markCopyMerged(root, sessionId);
  return { ok: true, merged: tip, into: record.from };
}

/** Drops a copy's merge held for the screen. The scratch folder goes; the project folder was never changed. */
export function cancelCopyMerge(root: string, sessionId: string): { ok: true } | { ok: false; reason: string } {
  const scratch = worktreePath(root, copyMergeId(sessionId));
  if (!existsSync(scratch)) return { ok: false, reason: 'No merge of this copy is open.' };
  if (operationIn(scratch)) {
    const aborted = cancelOperation(scratch);
    if (!aborted.ok) return aborted;
  }
  return removeWorktree(root, copyMergeId(sessionId)) ? { ok: true } : { ok: false, reason: 'The scratch folder of the merge could not be removed.' };
}

export type { ConflictFileView };
