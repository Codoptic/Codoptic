import type { ToolImage } from '@/lib/agent/providers/types';
import { renameConversation } from '@/lib/code-space/runtime/conversationList';
import { rewindConversation } from '@/lib/code-space/runtime/conversationRewind';
import { getEventStore } from '@/lib/code-space/runtime/eventStore';
import { copyRunRecord, listRunRecords, readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { branchContinuation, continueSession, latestContinuation } from '@/lib/code-space/runtime/sessionContinuation';
import { forkSessionThread, loadSessionThread, saveSessionThread, turnMarksOf } from '@/lib/code-space/runtime/sessionThreadStore';
import { projectForRun } from '@/lib/code-space/runtime/snapshots/runProject';
import { processShared } from '@/lib/processShared';
import { isLive } from './inbox';
import type { ActResult } from './types';

/** Going back to an earlier message, and going another way from one, as on the Mac. A message is named by the run that answered it. */

const no = (code: string, said: string): ActResult => ({ ok: false, code, said });

/** Sessions being taken back or branched now. A second tap must not go back once more from where the first one landed. */
const moving = processShared('goBack', () => new Set<string>());
async function oneAtATime(runId: string, work: (place: NonNullable<Awaited<ReturnType<typeof placeOf>>>) => Promise<ActResult>): Promise<ActResult> {
  const place = await placeOf(runId);
  if (!place) return no('gone', 'That session is no longer in the list.');
  if (moving.has(place.sessionId)) return no('busy', 'It is already going back. Give it a moment.');
  moving.add(place.sessionId);
  try {
    // Read again: what was true before this one's turn may not be now.
    return await work((await placeOf(runId)) ?? place);
  } finally {
    moving.delete(place.sessionId);
  }
}

async function placeOf(runId: string) {
  const run = await readRunRecord(runId, isLive);
  if (!run) return null;
  const all = (await listRunRecords(isLive, Number.POSITIVE_INFINITY)).filter((item) => item.sessionId === run.sessionId && !item.comparisonId);
  return { sessionId: run.sessionId, newest: all[0]?.runId ?? runId, busy: all.some((item) => isLive(item.runId)), mark: (await turnMarksOf(run.sessionId)).find((mark) => mark.runId === runId) };
}

/** The files and the conversation go back to just before the message, then the person's new words go in its place. */
export async function editMessage(runId: string, words: string, images?: ToolImage[]): Promise<ActResult> {
  return oneAtATime(runId, (place) => goBack(place, runId, words, images));
}

async function goBack(place: NonNullable<Awaited<ReturnType<typeof placeOf>>>, runId: string, words: string, images?: ToolImage[]): Promise<ActResult> {
  if (place.busy) return no('busy', 'It is still working. Stop it first.');
  if (!place.mark) return no('not_possible', 'The agent no longer remembers that message exactly, so it cannot go back to it.');
  // Asked before anything changes: without it nothing could be sent afterwards.
  if (!(await latestContinuation(place.sessionId))) return no('not_possible', 'This session can only be continued on your Mac.');
  const back = await rewindConversation({ sessionId: place.sessionId, ordinal: place.mark.ordinal, rootOf: async (id) => (await projectForRun(id))?.rootPath });
  if (!back.ok) return no('not_possible', back.reason);
  const from = await latestContinuation(place.sessionId);
  const result = from ? await continueSession(place.sessionId, from, words, undefined, images, undefined, { wentBack: { to: runId, from: place.newest } }) : null;
  if (!result?.ok) return { ok: false, code: 'not_started', said: `It went back, but the work did not start. ${result?.message ?? 'Send your message again.'}` };
  return { ok: true, said: back.skipped.length ? `It went back and started again. ${back.skipped.length} ${back.skipped.length === 1 ? 'file was' : 'files were'} left as they are.` : 'It went back and started again.', runId: result.runId };
}

/** A new session that knows everything up to this message's answer. The first one stays as it is, and no file changes. */
export async function branchFrom(runId: string, words: string): Promise<ActResult> {
  const place = await placeOf(runId);
  if (!place) return no('gone', 'That session is no longer in the list.');
  if (isLive(runId)) return no('busy', 'Wait for this answer to finish, then branch from it.');
  if (!place.mark) return no('not_possible', 'The agent no longer remembers that message exactly, so no branch can start there.');
  const target = `session:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  const copied = await forkSessionThread({ sourceSessionId: place.sessionId, targetSessionId: target, ordinal: place.mark.ordinal, includeReply: true });
  if (!copied.carried) return no('not_possible', copied.reason ?? 'The conversation could not be copied.');
  if (!(await branchContinuation(place.sessionId, target, place.mark.ordinal, runId))) return no('not_possible', 'This session can only be branched on your Mac.');
  const result = await continueSession(target, runId, words);
  return result.ok ? { ok: true, said: 'A new session has started from there.', runId: result.runId } : no(result.reason, result.message);
}

const newId = (kind: string) => `${kind}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

/** A copy of the whole conversation. The first one stays as it is, no file changes, and no new run starts. */
export async function forkConversation(runId: string, name?: string): Promise<ActResult> {
  return oneAtATime(runId, async (place) => {
    if (place.busy) return no('busy', 'It is still working. Stop it first.');
    const marks = await turnMarksOf(place.sessionId);
    const last = marks.at(-1);
    if (!last) return no('not_possible', 'There is no finished reply to fork from yet.');
    const target = newId('session');
    const copied = await forkSessionThread({ sourceSessionId: place.sessionId, targetSessionId: target, ordinal: last.ordinal, includeReply: true });
    if (!copied.carried) return no('not_possible', copied.reason ?? 'The conversation could not be copied.');
    const runs = (await listRunRecords(isLive, Number.POSITIVE_INFINITY)).filter((item) => item.sessionId === place.sessionId && !item.comparisonId).sort((a, b) => a.startedAt - b.startedAt);
    if (!runs.length) return no('gone', 'That session is no longer in the list.');
    const ids = new Map<string, string>();
    const store = getEventStore();
    for (const [index, run] of runs.entries()) {
      const nextId = `run:fork:${Date.now()}:${index}:${Math.random().toString(36).slice(2, 8)}`;
      ids.set(run.runId, nextId);
      await copyRunRecord(run, nextId, target);
      for (const event of await store.list(run.runId)) {
        await store.append({ id: newId('event'), type: event.type, projectId: event.projectId, sessionId: target, runId: nextId, payload: event.payload, createdAt: event.createdAt });
      }
    }
    const thread = await loadSessionThread(target, runs.at(-1)!.projectRoot);
    if (thread) {
      await saveSessionThread({ ...thread, turnMarks: (thread.turnMarks ?? []).map((mark) => (mark.runId && ids.has(mark.runId) ? { ...mark, runId: ids.get(mark.runId) } : mark)) });
    }
    const newest = ids.get(place.newest) ?? [...ids.values()].at(-1)!;
    await branchContinuation(place.sessionId, target, last.ordinal, newest);
    const title = runs[0]!.title;
    // A named branch is called what the person named it; otherwise it is called from the session it came from.
    await renameConversation(target, (name?.trim() || `Fork of ${title}`).slice(0, 200));
    return { ok: true, said: 'A copy of this session is in the list.', runId: newest };
  });
}
