import { runProjectChecks } from './copyChecks';
import { gitIn } from './mergeFiles';
import { askToResolveCopy } from './copyResolve';
import { copyRecordFor, copyMergeId } from './sessionCopy';
import { worktreePath } from './worktreeManager';
import { unmergedPaths, previewFile, saveFile, type Choice, type SaveHow, type ConflictFileView } from './mergeFiles';
import { cancelCopyMerge, cancelOperation, continueOperation, copyWorkRoot, finishCopyMerge, screenStateOf, type Operation } from './mergeSession';

/**
 * The conflict screen's service: one entry for the Mac route and the phone, so both do the same thing. A target is the
 * project's own folder (a merge, rebase or pull already in conflict there) or a conversation's copy (its merge held open).
 */

export type ScreenTarget = { kind: 'folder' } | { kind: 'copy'; sessionId: string };

export type ScreenRequest =
  | { action: 'state' }
  | { action: 'preview'; path: string; choices: Array<Choice | undefined> }
  | { action: 'save'; path: string; hash: string; how: SaveHow }
  | { action: 'cancel' }
  | { action: 'continue' }
  | { action: 'agent' };

export interface ScreenDeps {
  /** The project's own checks on the files, run in the copy (or the folder). */
  checks: (dir: string, changed: string[], ctx: { root: string }) => Promise<{ ok: boolean; output: string }>;
  /** Hands the rest to the conversation. */
  agent: (root: string, sessionId: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
}

/**
 * The project's own checks, run in the folder before a merge is finished (the copy's scratch, or the project folder). A command
 * that needs the person's OK is not run here; the finish says which one, and the queue can run it once they say yes.
 */
export async function defaultChecks(dir: string, changed: string[], ctx: { root: string }): Promise<{ ok: boolean; output: string }> {
  const tip = (gitIn(dir, ['rev-parse', 'HEAD']).stdout ?? '').trim();
  const outcome = await runProjectChecks(dir, changed, { root: ctx.root, approved: [] }, tip);
  if (outcome.status === 'passed' || outcome.status === 'none' || outcome.status === 'preexisting') return { ok: true, output: outcome.note };
  if (outcome.status === 'failed') return { ok: false, output: [outcome.note, ...outcome.lines].join('\n') };
  if (outcome.status === 'needs_approval') return { ok: false, output: `Needs your OK to run ${outcome.command}. Run it from the merge queue first, then finish.` };
  return { ok: false, output: outcome.status === 'timed_out' ? `${outcome.command} ran longer than 5 minutes.` : 'The checks were stopped.' };
}

export const defaultDeps: ScreenDeps = { checks: defaultChecks, agent: askToResolveCopy };

export type ScreenReply =
  | { ok: true; operation: Operation; labels: { ours: string; theirs: string }; files: ConflictFileView[]; preview?: { path: string; text: string; open: number }; done?: boolean; note?: string }
  | { ok: false; reason: string; changed?: boolean; operation?: Operation; labels?: { ours: string; theirs: string }; files?: ConflictFileView[] };

/** The folder the screen works in, and the names of the two sides there. */
function workFolder(root: string, target: ScreenTarget): { dir: string | undefined; scratch: boolean; labels?: { ours: string; theirs: string } } {
  if (target.kind === 'folder') return { dir: root, scratch: false };
  const dir = copyWorkRoot(root, target.sessionId);
  const record = copyRecordFor(root, target.sessionId);
  const scratch = dir !== undefined && dir === worktreePath(root, copyMergeId(target.sessionId));
  // A merge held for the screen goes from the copy's start to its branch; a copy's own update goes from the branch to the start.
  const labels = record && scratch ? { ours: record.from ?? 'the project', theirs: record.branch } : undefined;
  return { dir, scratch, labels };
}

export async function runScreen(root: string, target: ScreenTarget, request: ScreenRequest, deps: ScreenDeps = defaultDeps): Promise<ScreenReply> {
  const { dir, scratch, labels } = workFolder(root, target);
  if (!dir) return { ok: true, operation: null, labels: { ours: '', theirs: '' }, files: [] };
  const state = screenStateOf(dir, labels);
  switch (request.action) {
    case 'state':
      return { ok: true, ...state };
    case 'preview': {
      if (!state.files.some((file) => file.path === request.path)) return { ok: false, reason: `${request.path} is not in conflict.` };
      const preview = previewFile(dir, request.path, request.choices);
      return { ok: true, ...state, preview: { path: request.path, text: preview.text, open: preview.open } };
    }
    case 'save': {
      const saved = saveFile(dir, request.path, request.hash, request.how, state.labels);
      const after = screenStateOf(dir, labels);
      if (!saved.ok) return { ok: false, reason: saved.reason, ...(saved.changed ? { changed: true } : {}), operation: after.operation, labels: after.labels, files: after.files.map((file) => (file.path === request.path && saved.view ? saved.view : file)) };
      return { ok: true, ...after };
    }
    case 'cancel': {
      if (target.kind === 'copy' && scratch) {
        const dropped = cancelCopyMerge(root, target.sessionId);
        return dropped.ok ? { ok: true, operation: null, labels: state.labels, files: [], note: 'The merge is cancelled. The project folder was not changed.' } : { ok: false, reason: dropped.reason };
      }
      const cancelled = cancelOperation(dir);
      return cancelled.ok ? { ok: true, operation: null, labels: state.labels, files: [], note: 'Cancelled. The branch is back as it was before.' } : { ok: false, reason: cancelled.reason };
    }
    case 'continue': {
      const changed = unmergedPaths(dir);
      const checks = () => deps.checks(dir, changed, { root });
      if (target.kind === 'copy' && scratch) {
        const finished = await finishCopyMerge(root, target.sessionId, checks);
        if (!finished.ok) return { ok: false, reason: finished.reason, operation: state.operation, labels: state.labels, files: state.files };
        return { ok: true, operation: null, labels: state.labels, files: [], done: true, note: `Merged into ${finished.into}.` };
      }
      const went = await continueOperation(dir, checks);
      if (!went.ok) return { ok: false, reason: went.reason, operation: state.operation, labels: state.labels, files: state.files };
      const after = screenStateOf(dir, labels);
      return { ok: true, ...after, done: went.done, note: went.note ?? (went.done ? 'Finished. The checks pass.' : undefined) };
    }
    case 'agent': {
      if (target.kind !== 'copy' || !scratch) return { ok: false, reason: 'The conversation can only take over a copy\'s merge. Settle the rest here.' };
      const sent = await deps.agent(root, target.sessionId);
      return sent.ok ? { ok: true, ...state, note: 'Sent to the conversation to resolve the rest. Merge again when it has finished.' } : { ok: false, reason: sent.reason, operation: state.operation, labels: state.labels, files: state.files };
    }
  }
}
