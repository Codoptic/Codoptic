import { WAKE_HEADING } from '@/lib/code-space/clarificationAnswers';
import { mergeConflictFiles } from './mergeConflicts';
import { latestContinuation } from './sessionContinuation';
import { sessionCopyStatus } from './sessionCopy';
import { wakeFromPullRequest } from './wakes/dispatcher';

export interface ResolveDeps {
  /** The run the conversation last had, which the wake continues. */
  latest: (sessionId: string) => Promise<string | null>;
  /** Starts the conversation's next run with this message (or steers the live one). */
  wake: (sessionId: string, runId: string, message: string, notice: string) => Promise<'started' | 'busy' | 'gone' | 'needs_key'>;
}

const defaultResolveDeps: ResolveDeps = {
  latest: latestContinuation,
  wake: (sessionId, runId, message, notice) => wakeFromPullRequest(sessionId, runId, message, notice),
};

/**
 * Sends the conversation to bring its base branch into its copy's branch and resolve the conflicts there. The person merges
 * again from their card once the run has finished. Nothing in the project folder changes here.
 */
export async function askToResolveCopy(root: string, sessionId: string, deps: ResolveDeps = defaultResolveDeps): Promise<{ ok: true } | { ok: false; reason: string }> {
  const status = sessionCopyStatus(root, sessionId);
  if (!status) return { ok: false, reason: 'This conversation has no copy of the project.' };
  if (!status.from) return { ok: false, reason: 'The project folder was not on a branch when the copy was made, so there is no branch to merge into.' };
  const files = mergeConflictFiles(root, status.from, status.branch);
  if (!files.length) return { ok: false, reason: `${status.branch} no longer conflicts with ${status.from}. Merge it again.` };
  const runId = await deps.latest(sessionId);
  if (!runId) return { ok: false, reason: 'This conversation has no earlier run to continue, so nothing was sent.' };
  const message = [
    `${WAKE_HEADING} The person asked for the merge conflicts with ${status.from} to be resolved on ${status.branch}.`,
    `Merge ${status.from} into ${status.branch} in your copy of the project. Resolve the conflicts in: ${files.join(', ')}. Run the checks, then commit on ${status.branch}.`,
    `Never force-push, and do not merge into ${status.from}: the person merges it from their card once you have finished.`,
  ].join('\n\n');
  const result = await deps.wake(sessionId, runId, message, `Resolve the conflicts on ${status.branch}.`).catch(() => 'busy' as const);
  if (result === 'started') return { ok: true };
  if (result === 'gone') return { ok: false, reason: 'This conversation has no run to continue, so nothing was sent.' };
  if (result === 'needs_key') return { ok: false, reason: 'The conversation has no model key to run with, so nothing was sent.' };
  return { ok: false, reason: 'The conversation is busy. Try again in a few minutes.' };
}

/**
 * Sends the conversation to fix a failing check in its copy and commit the fix on the copy's branch. Like the conflict case, the
 * person merges again from the queue once it has finished; nothing in the project folder changes here.
 */
export async function askToFixCheck(root: string, sessionId: string, command: string, lines: string[], deps: ResolveDeps = defaultResolveDeps): Promise<{ ok: true } | { ok: false; reason: string }> {
  const status = sessionCopyStatus(root, sessionId);
  if (!status) return { ok: false, reason: 'This conversation has no copy of the project.' };
  const runId = await deps.latest(sessionId);
  if (!runId) return { ok: false, reason: 'This conversation has no earlier run to continue, so nothing was sent.' };
  const message = [
    `${WAKE_HEADING} The person asked for the failing check to be fixed on ${status.branch}.`,
    `${command} fails in your copy. Its last lines:\n${lines.slice(-20).join('\n')}`,
    `Fix it in your copy of the project, run the checks, then commit on ${status.branch}. Never force-push, and do not merge into ${status.from ?? 'the project branch'}: the person merges it from the queue once you have finished.`,
  ].join('\n\n');
  const result = await deps.wake(sessionId, runId, message, `Fix ${command} on ${status.branch}.`).catch(() => 'busy' as const);
  if (result === 'started') return { ok: true };
  if (result === 'gone') return { ok: false, reason: 'This conversation has no run to continue, so nothing was sent.' };
  if (result === 'needs_key') return { ok: false, reason: 'The conversation has no model key to run with, so nothing was sent.' };
  return { ok: false, reason: 'The conversation is busy. Try again in a few minutes.' };
}
