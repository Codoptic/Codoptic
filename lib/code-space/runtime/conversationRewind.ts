import { restoreSnapshot, snapshotForRun } from './snapshots/shadowGit';
import { acquireWorkspaceLock, releaseWorkspaceLock, workspaceLockOwner } from './workspaceLock';
import { restoreSessionRecords } from './sessionRecords';
import { cutContinuation } from './sessionContinuation';
import { takeBackRuns } from './conversationList';
import { cutSessionThreadBefore, turnMarkFor, turnMarksOf } from './sessionThreadStore';

export type ConversationRewindOutcome =
  | { ok: true; snapshotId: string; restored: string[]; deleted: string[]; skipped: string[] }
  /** `noRecord`: the server keeps nothing for this message, so another way back may still work. Nothing was changed. */
  | { ok: false; reason: string; noRecord?: true };

/**
 * Rewinds a conversation to just before the user's message `ordinal`: the project's files go back to the snapshot the run that
 * answered that message took when it started, and the conversation is cut before the message. Both are read from disk, so this
 * still works after a restart. Nothing changes when the files cannot be put back, and the reason says which step stopped it.
 */
export async function rewindConversation(args: {
  sessionId: string;
  ordinal: number;
  /** The project folder a run works in (a conversation copy's own folder, for a run in one). */
  rootOf: (runId: string) => Promise<string | undefined>;
}): Promise<ConversationRewindOutcome> {
  const found = await turnMarkFor(args.sessionId, args.ordinal);
  if (!found.ok) return { ...found, noRecord: true };
  const runId = found.mark.runId;
  if (!runId) return { ok: false, reason: 'This message was sent before rewinds were kept for it, so its files cannot be put back. Nothing was changed.', noRecord: true };
  const root = await args.rootOf(runId);
  if (!root) return { ok: false, reason: 'The project folder of that run is not known any more, so its files cannot be put back. Nothing was changed.', noRecord: true };
  const snapshot = await snapshotForRun(root, runId);
  if (!snapshot) return { ok: false, reason: 'There is no file snapshot for this message on disk (it may have been cleaned up), so its files cannot be put back. Nothing was changed.', noRecord: true };
  if (workspaceLockOwner(root)) return { ok: false, reason: 'Another run is changing this project right now. Stop it first, then rewind.' };

  const lockId = `rewind:${args.sessionId}`;
  try {
    acquireWorkspaceLock(root, lockId, { alone: true });
  } catch {
    return { ok: false, reason: 'Another run is changing this project right now. Stop it first, then rewind.' };
  }
  try {
    const outcome = await restoreSnapshot(root, snapshot.id);
    // The conversation is cut only after the files are back: a failed restore leaves both as they were.
    if (!outcome.ok) return { ok: false, reason: `The files could not be put back: ${outcome.reason}. Nothing was changed.` };
    await restoreSessionRecords(root, args.sessionId, runId);
    const marks = await turnMarksOf(args.sessionId);
    await cutSessionThreadBefore(args.sessionId, args.ordinal);
    // What an answer from a phone or by email goes on from ends at the same place, or it would bring the removed messages back.
    await cutContinuation(args.sessionId, args.ordinal, marks.find((mark) => mark.ordinal === args.ordinal - 1)?.runId);
    await takeBackRuns(marks.filter((mark) => mark.ordinal >= args.ordinal && mark.runId).map((mark) => mark.runId!));
    return { ok: true, snapshotId: snapshot.id, restored: outcome.restored, deleted: outcome.deleted, skipped: outcome.skipped };
  } finally {
    releaseWorkspaceLock(root, lockId);
  }
}
