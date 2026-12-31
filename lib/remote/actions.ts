import { projectIdOf } from './projectId';
import { requestedEffort } from '@/lib/agent/providers/effort';
import { EffortLevelSchema } from '@/lib/code-space/runtime/run/schemas';
import path from 'node:path';
import { z } from 'zod';
import { archiveConversations, asListed, pinConversation, placeConversation, removeConversations, renameConversation, unarchiveConversations } from '@/lib/code-space/runtime/conversationList';
import { moveSessionThread } from '@/lib/code-space/runtime/sessionThreadStore';
import { answerToolCall } from '@/lib/code-space/runtime/answerToolCall';
import { questionLabels } from '@/lib/code-space/clarificationAnswers';
import type { CodeSpaceClarifyingQuestion } from '@/lib/code-space/core';
import { startDetachedRun } from '@/lib/code-space/runtime/detachedRun';
import { RunAgentSchema } from '@/lib/code-space/runtime/run/schemas';
import { getParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { projectRootForRun } from '@/lib/code-space/runtime/approvalRoots';
import { undoMemoryChange } from '@/lib/code-space/runtime/memoryUndo';
import { ProjectManager } from '@/lib/code-space/runtime/projectManager';
import { abortRun } from '@/lib/code-space/runtime/runAbortRegistry';
import { listRunRecords, readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { answerAllQuestions, answerQuestion, continueSession, nextQuestion, readContinuation } from '@/lib/code-space/runtime/sessionContinuation';
import { PicturesSchema } from '@/lib/code-space/images/pictures';
import { settleReview } from '@/lib/code-space/runtime/settleReview';
import { editQueuedSteer, enqueueSteer, listQueuedSteer, removeQueuedSteer } from '@/lib/code-space/runtime/steerQueue';
import { processShared } from '@/lib/processShared';
import { guardPath } from '@/lib/security/pathGuard';
import { changeAccess } from '@/lib/code-space/runtime/changeAccess';
import { phoneAutonomy, setPhonePolicy } from './phonePolicy';
import { pauseAll } from '@/lib/code-space/runtime/pauseAll';
import { requestFinish } from '@/lib/code-space/runtime/finishRequest';
import { SIDE_QUESTION_CHARS } from '@/lib/code-space/runtime/sideQuestion';
import { askToCompact, compactSavedThread } from '@/lib/code-space/runtime/contextControl';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import { FREE_ROUTER_MODELS } from '@/lib/agent/utils/provider-models';
import { listActiveRuns } from '@/lib/code-space/runtime/runClients';
import { listBranches, switchBranch, type BranchChoice } from '@/lib/code-space/runtime/gitBranches';
import { PublicError } from '@/lib/code-space/runtime/publicErrors';
import { messageTask, stopTasks } from '@/lib/code-space/runtime/taskBoard';
import { isWatchingFinish, watchFinish } from './watchFinish';
import { branchFrom, editMessage, forkConversation } from './goBack';
import { revisePlan, settleCopy } from './planAndCopy';
import { getEventStore } from '@/lib/code-space/runtime';
import { setFileChange, setHunkChange } from './changes';
import { askAside } from './aside';
import { AttachmentsSchema, storeAttachments, storePictures, withFiles } from './attachments';
import { PHONE_MODELS } from './options';
import { isCritical } from './critical';
import { cancelWake, wakeNow } from '@/lib/code-space/runtime/wakes/dispatcher';
import { loadWake } from '@/lib/code-space/runtime/wakes/store';
import { isLive } from './inbox';
import { startSchedule, switchSchedule } from './schedules';
import { createFolder, FolderProblem, insideHome, type FolderAction } from './folders';
import { phoneDefaults } from './settingsModels';
import type { ActResult, PhoneProject } from './types';

/** What a phone may do. Each action names the one thing it is about, and says in words what came of it. */

const id = z.string().min(1).max(200);
/** Made by the phone for one press of a button, so a press sent twice over a bad connection counts once. */
const requestId = z.string().min(8).max(64);
const text = z.string().trim().min(1).max(8_000);

/** What the passkey is checked for when a phone turns Full access on. */
export const ACCESS_REQUEST = 'full-access';
/** What the passkey is checked for when a phone lets edits through without review. */
export const POLICY_REQUEST = 'changes-auto';

export const ActSchema = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('approve'), requestId, toolCallId: id, site: z.boolean().optional(), /** For longer than once: until the run ends, or a rule kept for the project. */ keep: z.enum(['run', 'always']).optional(), values: z.record(z.string().max(200), z.union([z.string().max(2_000), z.number(), z.boolean()])).optional() }),
  z.strictObject({ do: z.literal('decline'), requestId, toolCallId: id, say: text.optional() }),
  // Takes back a memory save or forget the run made, inside its few seconds. The server checks the memory is still as it was.
  z.strictObject({ do: z.literal('memory.undo'), requestId, runId: id, token: z.string().regex(/^[a-f0-9]{32}$/) }),
  z.strictObject({ do: z.literal('answer'), requestId, runId: id, questionId: id, picks: z.array(z.string().max(2_000)).max(100), text: text.optional() }),
  z.strictObject({ do: z.literal('answers'), requestId, runId: id, answers: z.array(z.strictObject({ questionId: id, picks: z.array(z.string().max(2_000)).max(100), text: text.optional() })).min(1).max(20) }),
  z.strictObject({ do: z.literal('review'), requestId, runId: id, keep: z.boolean() }),
  z.strictObject({
    do: z.literal('say'), requestId, runId: id, text, images: PicturesSchema.optional(), files: AttachmentsSchema.optional(),
    /** Instructions for the agent that the person did not type: kept out of their bubble, read by the agent with the message. */
    note: z.string().trim().min(1).max(4_000).optional(),
    /** While it works: cut in now. Otherwise the message waits for the agent's next step and can still be changed. */
    now: z.boolean().optional(),
    /** For this message and those after it. A working run keeps what it has. */
    mode: z.enum(['ask', 'plan', 'code']).optional(), model: z.enum(PHONE_MODELS).optional(), thinking: z.boolean().optional(), effort: EffortLevelSchema.optional(),
    /** The agent that does the next message (mode code): another agent on the Mac, or null for Codoptic's own. Missing keeps the saved one. */
    agent: z.union([RunAgentSchema, z.null()]).optional(),
  }),
  z.strictObject({ do: z.literal('queued'), requestId, runId: id, id, to: z.enum(['edit', 'remove', 'now']), text: text.optional() }),
  z.strictObject({ do: z.literal('edit'), requestId, runId: id, text, images: PicturesSchema.optional(), files: AttachmentsSchema.optional() }),
  z.strictObject({ do: z.literal('branch'), requestId, runId: id, text }),
  z.strictObject({ do: z.literal('fork'), requestId, runId: id, name: z.string().trim().min(1).max(200).optional() }),
  z.strictObject({ do: z.literal('move'), requestId, sessionId: id, project: id }),
  z.strictObject({ do: z.literal('pin'), requestId, sessionId: id, on: z.boolean() }),
  z.strictObject({ do: z.literal('task_note'), requestId, runId: id, task: z.string().min(1).max(300), text: z.string().trim().min(1).max(4_000) }),
  z.strictObject({ do: z.literal('rate'), requestId, runId: id, rating: z.enum(['good', 'bad', 'clear']), reason: z.string().trim().max(500).optional() }),
  z.strictObject({ do: z.literal('build'), requestId, runId: id }),
  z.strictObject({ do: z.literal('revise'), requestId, runId: id, version: z.number().int().min(1).max(1_000), comments: z.array(z.strictObject({ step: z.number().int().min(0).max(500).optional(), text: z.string().trim().min(1).max(1_000) })).min(1).max(30) }),
  z.strictObject({ do: z.literal('copy'), requestId, runId: id, to: z.enum(['merge', 'delete', 'queue']), force: z.boolean().optional() }),
  z.strictObject({ do: z.literal('stop'), requestId, runId: id }),
  z.strictObject({ do: z.literal('finish'), requestId, runId: id }),
  z.strictObject({ do: z.literal('pause'), requestId, paused: z.boolean() }),
  z.strictObject({ do: z.literal('access'), requestId, full: z.boolean(), toolCallId: z.literal(ACCESS_REQUEST) }),
  z.strictObject({ do: z.literal('policy'), requestId, policy: z.enum(['auto', 'manual']), toolCallId: z.literal(POLICY_REQUEST).optional() }),
  z.strictObject({ do: z.literal('schedule'), requestId, id, on: z.boolean() }),
  z.strictObject({ do: z.literal('run_schedule'), requestId, id }),
  z.strictObject({ do: z.literal('file'), requestId, runId: id, path: z.string().min(1).max(1_000), undo: z.boolean() }),
  z.strictObject({ do: z.literal('hunk'), requestId, runId: id, path: z.string().min(1).max(1_000), hunk: z.string().min(1).max(40), undo: z.boolean() }),
  z.strictObject({ do: z.literal('wake'), requestId, runId: id, on: z.boolean() }),
  z.strictObject({ do: z.literal('rename'), requestId, sessionId: id, title: z.string().trim().min(1).max(200) }),
  z.strictObject({ do: z.literal('remove'), requestId, sessionId: id }),
  z.strictObject({ do: z.literal('archive'), requestId, sessionId: id, on: z.boolean() }),
  z.strictObject({ do: z.literal('side'), requestId, runId: id, text: z.string().trim().min(1).max(SIDE_QUESTION_CHARS) }),
  z.strictObject({ do: z.literal('compact'), requestId, runId: id, focus: z.string().trim().max(500).optional(), cut: z.object({ side: z.enum(['upTo', 'from']), role: z.enum(['user', 'assistant']), text: z.string().min(1).max(20_000) }).optional() }),
  z.strictObject({ do: z.literal('watch'), requestId, sessionId: id, on: z.boolean() }),
  z.strictObject({ do: z.literal('task_stop'), requestId, runId: id, task: z.string().min(1).max(300) }),
]);
export type Act = z.infer<typeof ActSchema>;
export const StartSchema = z.strictObject({
  requestId, project: id, prompt: text, mode: z.enum(['ask', 'plan', 'code']), goal: z.boolean().optional(), hours: z.number().int().min(1).max(2160).optional(), images: PicturesSchema.optional(), files: AttachmentsSchema.optional(),
  /** Blank or missing: the Mac's default. */
  model: z.enum(PHONE_MODELS).optional(),
  thinking: z.boolean().optional(),
  /** How hard the model thinks (effort.ts). Missing takes the phone's default; Off is sent as 'off'. */
  effort: EffortLevelSchema.optional(),
  /** Work in the conversation's own copy of the project (a git worktree on its own branch). */
  ownCopy: z.boolean().optional(),
  copyFrom: z.string().trim().min(1).max(200).optional(),
  /** Another agent on the Mac that does the work, in mode code. */
  agent: RunAgentSchema.optional(),
  /** A branch of the project to work on, or a new one made from where the project is now. */
  branch: z.strictObject({ name: z.string().trim().min(1).max(200), create: z.boolean() }).optional(),
});

const yes = (said: string, runId?: string): ActResult => ({ ok: true, said, ...(runId ? { runId } : {}) });
const no = (code: string, said: string): ActResult => ({ ok: false, code, said });

const done = processShared('remote.done', () => new Map<string, { result: Promise<ActResult>; at: number }>());
/** Longer than a phone keeps trying. */
const REMEMBERED_MS = 15 * 60_000;

/** The same press answers the same way, however often it arrives. One that failed may be tried again. */
export async function once(key: string, action: () => Promise<ActResult>): Promise<ActResult> {
  const known = done.get(key);
  if (known) return known.result;
  const running = action();
  const now = Date.now();
  for (const [old, { at }] of done) if (now - at > REMEMBERED_MS) done.delete(old);
  done.set(key, { result: running, at: now });
  try {
    const result = await running;
    if (!result.ok) done.delete(key);
    return result;
  } catch (error) {
    done.delete(key);
    throw error;
  }
}

/** `confirmed`: the waiting request this phone has just checked its passkey for. */
export async function act(action: Act, confirmed: string | null): Promise<ActResult> {
  switch (action.do) {
    case 'approve': {
      const call = getParkedToolCall(action.toolCallId);
      if (!call) return no('gone', 'That is no longer waiting for an answer.');
      if (call.setup) return no('at_mac', 'This has to be set up at your Mac.');
      if (confirmed !== action.toolCallId && isCritical(call, await projectRootForRun(call.runId))) return no('confirm', 'Confirm this one with your passkey.');
      if (action.site && !call.grant) return no('not_possible', 'This can only be approved once.');
      if (action.keep && (call.everyTime || call.grant || (action.keep === 'always' && !call.suggestedRule))) return no('not_possible', 'This can only be approved once.');
      const answer = await answerToolCall(action.toolCallId, { decision: 'approved', scope: action.keep === 'always' ? 'always' : action.site || action.keep ? 'session' : 'once', ...(action.values ? { values: action.values } : {}) });
      return answer.status === 200 && answer.body.approved !== false ? yes(action.values ? 'Sent.' : action.site ? 'Approved. The site is allowed for this run.' : action.keep === 'always' ? 'Approved, and always in this project.' : action.keep ? 'Approved until this work ends.' : 'Approved.') : no('gone', String(answer.body.error ?? answer.body.reason ?? 'That was not approved.'));
    }
    case 'memory.undo': {
      const root = await projectRootForRun(action.runId);
      if (!root) return no('gone', 'That run is no longer here.');
      const undone = await undoMemoryChange(root, action.token);
      return undone.ok ? yes('Undone.') : no('gone', undone.why);
    }
    case 'decline': {
      const call = getParkedToolCall(action.toolCallId);
      if (!call) return no('gone', 'That is no longer waiting for an answer.');
      // The words go first, so the run finds them as soon as the refusal lets it go on.
      let told = false;
      if (action.say && call.runId) {
        try {
          enqueueSteer(call.runId, action.say, 'steer');
          told = true;
        } catch {
          // Too many messages are waiting. The refusal still goes through, and the answer says the words did not.
        }
      }
      const answer = await answerToolCall(action.toolCallId, { decision: 'rejected', reason: action.say ? 'Declined: the person answered with an instruction instead.' : 'Declined by the person, from their phone.' });
      return answer.status === 200 ? yes(told ? 'Declined. The agent has your words.' : action.say ? 'Declined, but your words were not sent: too many messages are waiting.' : 'Declined.') : no('gone', String(answer.body.error ?? 'That was already answered.'));
    }
    case 'answer': return answerFor(action);
    case 'answers': return answerTogether(action);
    case 'review': {
      const run = await readRunRecord(action.runId, isLive);
      if (!run) return no('gone', 'That session is no longer in the list.');
      const said = await settleReview(run.sessionId, run.runId, action.keep ? 'confirm' : 'cancel');
      return said.startsWith('Nothing was changed') ? no('gone', said) : yes(said, run.runId);
    }
    case 'say':
    case 'build': {
      // The files are kept first, so the words point at them whether the run is working or not.
      const words = action.do === 'say' ? withFiles(action.text, await storeAttachments(action.files ?? [])) : '';
      if (action.do === 'say' && isLive(action.runId)) {
        try {
          // A message reaches a working agent as words, so its pictures go as files the agent opens.
          const message = enqueueSteer(action.runId, withFiles(words, await storePictures(action.images ?? [])), action.now ? 'steer' : 'queue', action.note);
          await getEventStore().emit({ type: 'user.steering', runId: action.runId, payload: message });
        } catch (error) {
          return no('not_possible', (error as Error).message);
        }
        return yes(action.now ? 'Sent. The agent reads it now.' : 'Queued. The agent reads it at its next step.', action.runId);
      }
      const run = await readRunRecord(action.runId, isLive);
      if (!run) return no('gone', 'That session is no longer in the list.');
      const result = await continueSession(run.sessionId, run.runId, action.do === 'build' ? { build: true } : words, undefined, action.do === 'say' ? action.images : undefined, undefined, action.do === 'say' ? { ...(action.note ? { note: action.note } : {}), setup: { autonomy: phoneAutonomy(), ...(action.mode ? { mode: action.mode } : {}), ...(action.model ? { model: action.model, providerId: 'freerouter' as const } : {}), ...(action.thinking !== undefined ? { thinking: action.thinking } : {}), ...(action.effort !== undefined ? { effort: action.effort } : {}), ...(action.agent !== undefined ? { agent: action.agent } : {}) } } : { setup: { autonomy: phoneAutonomy() } });
      return result.ok ? yes(action.do === 'build' ? 'The agent is building the plan.' : 'The agent has started on it.', result.runId) : no(result.reason, result.message);
    }
    case 'revise': return revisePlan(action.runId, action.version, action.comments);
    case 'copy': return settleCopy(action.runId, action.to, action.force);
    case 'queued': return changeQueued(action);
    case 'edit': return editMessage(action.runId, withFiles(action.text, await storeAttachments(action.files ?? [])), action.images);
    case 'branch': return branchFrom(action.runId, action.text);
    case 'fork': return forkConversation(action.runId, action.name);
    case 'move': return movePhoneConversation(action.sessionId, action.project);
    case 'pin':
      await pinConversation(action.sessionId, action.on);
      return yes(action.on ? 'Kept on top.' : 'No longer kept on top.');
    case 'finish':
      if (!isLive(action.runId)) return no('gone', 'The run had already ended.');
      requestFinish(action.runId);
      return yes('It will stop after this step.', action.runId);
    case 'pause':
      await pauseAll(action.paused);
      return yes(action.paused ? 'Everything is paused. A command already running finishes first.' : 'Everything carries on.');
    case 'access': {
      if (action.full && confirmed !== ACCESS_REQUEST) return no('confirm', 'Confirm this with your passkey.');
      const now = await changeAccess(action.full);
      if (action.full && !now.full) return no('not_possible', 'Full access was limited on this Mac, so it cannot be turned on.');
      return yes(now.full ? 'Full access is on. Nothing asks for permission now.' : 'Full access is off. Risky steps ask you again.');
    }
    case 'policy': {
      if (action.policy === 'auto' && confirmed !== POLICY_REQUEST) return no('confirm', 'Confirm this with your passkey.');
      setPhonePolicy(action.policy);
      return yes(action.policy === 'manual' ? 'Each change waits until you keep or undo it.' : 'Safe edits are kept. Risky steps still ask.');
    }
    case 'schedule': return switchSchedule(action.id, action.on);
    case 'run_schedule': return startSchedule(action.id);
    case 'file': return setFileChange(action.runId, action.path, action.undo);
    case 'hunk': return setHunkChange(action.runId, action.path, action.hunk, action.undo);
    case 'wake': {
      const run = await readRunRecord(action.runId, isLive);
      if (!run) return no('gone', 'That session is no longer in the list.');
      if (!action.on) return (await cancelWake(run.sessionId)) ? yes('It stays asleep. Write a message to go on.') : no('gone', 'It was no longer waiting.');
      if (!(await wakeNow(run.sessionId))) return no('gone', 'It was no longer waiting.');
      return (await loadWake(run.sessionId)) ? no('busy', 'Another run is working in this project. It tries again by itself.') : yes('It is awake.');
    }
    case 'rename':
      await renameConversation(action.sessionId, action.title);
      return yes('Renamed, on your Mac too.');
    case 'remove': {
      const runs = (await listRunRecords(isLive, Number.POSITIVE_INFINITY)).filter((run) => run.sessionId === action.sessionId);
      if (runs.some((run) => isLive(run.runId) || run.state === 'asleep')) return no('busy', 'It is still working. Stop it first.');
      await removeConversations([action.sessionId], Date.now(), { history: true });
      return yes('Removed from the list.');
    }
    // Put away, not removed: it stays on the list for the Archived view, and comes back with Unarchive.
    case 'archive':
      if (action.on) await archiveConversations([action.sessionId]);
      else await unarchiveConversations([action.sessionId]);
      return yes(action.on ? 'Archived. Find it under Archived.' : 'Back in the list.');
    case 'side': return askAside(action.runId, action.text);
    case 'compact': {
      const run = await readRunRecord(action.runId, isLive);
      if (!run) return no('gone', 'That session is no longer in the list.');
      if (action.cut) {
        if (isLive(action.runId)) return no('busy', 'Stop the work first, then shorten from a message.');
        const chosen = run.model || FREE_ROUTER_MODELS[0]!;
        try {
          const credentials = await resolveProviderCredentials(run.projectRoot, { providerId: 'freerouter', apiKey: '', model: chosen });
          const outcome = await compactSavedThread({
            sessionId: run.sessionId,
            root: run.projectRoot,
            cut: action.cut,
            session: { id: 'freerouter', model: chosen, apiKey: credentials.apiKey || 'local', endpoint: credentials.endpoint },
            isBusy: () => listActiveRuns().some((item) => item.runId === action.runId),
          });
          return outcome.ok ? yes(`Shortened from about ${outcome.before} to ${outcome.after} tokens.`) : no('no', outcome.reason);
        } catch (error) {
          return no('no', error instanceof Error ? error.message : 'The conversation could not be shortened.');
        }
      }
      askToCompact(run.sessionId, action.focus ?? '');
      return yes('It will shorten this conversation at its next step.');
    }
    case 'watch':
      watchFinish(action.sessionId, action.on);
      return yes(action.on ? 'I will tell you when it finishes. Then this is off again.' : 'Off.');
    case 'task_stop': {
      const run = await readRunRecord(action.runId, isLive);
      if (!run) return no('gone', 'That session is no longer in the list.');
      return (await stopTasks(run.sessionId, action.runId, action.task)) > 0 ? yes('Stopped.') : no('gone', 'It had already ended.');
    }
    case 'task_note': {
      const run = await readRunRecord(action.runId, isLive);
      if (!run) return no('gone', 'That session is no longer in the list.');
      const sent = await messageTask(run.sessionId, action.runId, action.task, action.text);
      return sent.ok ? yes('Sent. The helper reads it at its next step.') : no('not_possible', sent.text);
    }
    case 'rate': {
      // A mark on a finished reply. A reason comes only with a bad mark; "clear" takes the mark away.
      const run = await readRunRecord(action.runId, isLive);
      if (!run) return no('gone', 'That session is no longer in the list.');
      const rating = action.rating === 'clear' ? null : action.rating;
      const reason = rating === 'bad' ? action.reason?.trim() || undefined : undefined;
      await getEventStore().emit({ type: 'reply.feedback', runId: action.runId, payload: { rating, ...(reason ? { reason } : {}) } });
      return yes(rating ? 'Thanks. It is kept with this reply.' : 'Mark cleared.', action.runId);
    }
    case 'stop':
      return isLive(action.runId) && abortRun(action.runId, 'Stopped from the phone.') ? yes('Stopped.', action.runId) : no('gone', 'The run had already ended.');
  }
}

const UNFINISHED = new Set(['working', 'queued', 'blocked', 'waiting', 'asleep']);

/** The conversation now belongs to another project. The phone names the project by id, never by folder. */
async function movePhoneConversation(sessionId: string, projectId: string): Promise<ActResult> {
  const project = (await phoneProjects()).find((item) => item.id === projectId);
  if (!project) return no('gone', 'That project is no longer on this Mac.');
  const last = (await listRunRecords(isLive, Number.POSITIVE_INFINITY)).filter((run) => run.sessionId === sessionId).sort((a, b) => b.startedAt - a.startedAt)[0];
  if (!last) return no('gone', 'That session is no longer in the list.');
  if (isLive(last.runId) || UNFINISHED.has(last.state)) return no('busy', 'Stop its run first.');
  const current = (await asListed([last]))[0]?.projectRoot ?? last.projectRoot;
  if (current === project.root) return yes('It is already in that project.');
  await moveSessionThread(sessionId, project.root);
  await placeConversation(sessionId, project.root);
  return yes(`Moved to ${project.name}.`);
}

/** A message that still waits for the agent's next step: changed, taken back, or sent in at once. */
async function changeQueued(action: Extract<Act, { do: 'queued' }>): Promise<ActResult> {
  const waiting = isLive(action.runId) ? listQueuedSteer(action.runId).find((item) => item.id === action.id) : undefined;
  if (!waiting) return no('gone', 'The agent has already read that message.');
  if (action.to === 'edit') {
    if (!action.text) return no('empty', 'Write the message first.');
    editQueuedSteer(action.runId, action.id, action.text);
    await getEventStore().emit({ type: 'user.steering.edited', runId: action.runId, payload: { id: action.id, text: action.text } });
  } else {
    // Sent in before it leaves the queue, so it is never in neither.
    if (action.to === 'now') enqueueSteer(action.runId, waiting.text, 'steer');
    removeQueuedSteer(action.runId, action.id);
    await getEventStore().emit({ type: 'user.steering.removed', runId: action.runId, payload: { id: action.id } });
  }
  return yes(action.to === 'edit' ? 'Changed.' : action.to === 'now' ? 'Sent. The agent reads it now.' : 'Taken back.');
}

/** What is wrong with an answer, in words, or null. */
function wrongAnswer(question: CodeSpaceClarifyingQuestion, picks: string[]): string | null {
  const labels = questionLabels(question);
  if (picks.some((pick) => !labels.includes(pick))) return 'That is not one of the answers.';
  return picks.length > 1 && !question.allowMultiple ? `Pick one answer: ${question.question}` : null;
}

/** Every question of a run at once. One passed over is left to the agent. */
async function answerTogether(action: Extract<Act, { do: 'answers' }>): Promise<ActResult> {
  const run = await readRunRecord(action.runId, isLive);
  const saved = run && (await readContinuation(run.sessionId, run.runId));
  if (!run || !saved?.questions.length) return no('gone', 'Those questions are no longer waiting. The conversation has moved on.');
  const given = new Map(action.answers.map((answer) => [answer.questionId, answer]));
  const answers: Record<string, string[]> = {};
  for (const question of saved.questions) {
    const answer = given.get(question.id);
    if (!answer) return no('not_possible', 'The questions have changed. Close this and open it again.');
    const wrong = wrongAnswer(question, answer.picks);
    if (wrong) return no('not_possible', wrong);
    answers[question.id] = [...answer.picks, ...(answer.text ? [`Other: ${answer.text}`] : [])];
  }
  if (!(await answerAllQuestions(run.sessionId, run.runId, answers))) return no('gone', 'Those questions were already answered.');
  const result = await continueSession(run.sessionId, run.runId);
  return result.ok ? yes('Answered. The agent is carrying on.', result.runId) : no(result.reason, `Your answers are saved, but the run did not start. ${result.message}`);
}

async function answerFor(action: Extract<Act, { do: 'answer' }>): Promise<ActResult> {
  const run = await readRunRecord(action.runId, isLive);
  const saved = run && (await readContinuation(run.sessionId, run.runId));
  const question = saved?.questions.find((item) => item.id === action.questionId);
  if (!run || !saved || !question) return no('gone', 'That question is no longer waiting. The conversation has moved on.');
  const wrong = wrongAnswer(question, action.picks);
  if (wrong) return no('not_possible', wrong);
  const answer = [...action.picks, ...(action.text ? [action.text] : [])];
  if (!answer.length) return no('empty', 'Pick an answer or write your own.');
  const next = await answerQuestion(run.sessionId, run.runId, question.id, answer);
  if (!next) return no('gone', 'That question was already answered.');
  if (nextQuestion(next)) return yes('Saved. Here is the next question.', run.runId);
  const result = await continueSession(run.sessionId, run.runId);
  return result.ok ? yes('Answered. The agent is carrying on.', result.runId) : no(result.reason, `Your answer is saved, but the run did not start. ${result.message}`);
}

/** Where tests and tools put throwaway folders. They are work of the moment, not projects to choose. */
const THROWAWAY = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
const throwaway = (root: string) => THROWAWAY.some((folder) => root.startsWith(`${folder}/`));

const asProject = (root: string): PhoneProject & { root: string } => ({ id: projectIdOf(root), name: path.basename(root), folder: path.dirname(root).replace(process.env.HOME ?? '\0', '~'), root });

/**
 * The folders a phone may start work in, last used first: those used on this Mac, and those chosen or made from the phone. A
 * session's own copy is not one of them, but its files can be looked at from the session (`copies`).
 */
export async function phoneProjects({ copies = false }: { copies?: boolean } = {}): Promise<Array<PhoneProject & { root: string }>> {
  const [runs, projects] = await Promise.all([listRunRecords(isLive, 300), new ProjectManager().listProjects().catch(() => [])]);
  const used = new Map<string, number>();
  for (const [root, at] of [...runs.flatMap((run) => [...(run.homeRoot ? [run.homeRoot] : []), ...(copies || !run.homeRoot ? [run.projectRoot] : [])].map((root) => [root, run.startedAt] as const)), ...projects.map((project) => [project.rootPath, project.updatedAt] as const)]) used.set(root, Math.max(used.get(root) ?? 0, at));
  const roots = [...used].sort((a, b) => b[1] - a[1]).map(([root]) => root).filter((root) => path.isAbsolute(root) && !throwaway(root) && guardPath(root).ok);
  const { stat } = await import('node:fs/promises');
  const there = await Promise.all(roots.map((root) => stat(root).then((info) => info.isDirectory(), () => false)));
  return roots.filter((_, index) => there[index]).map(asProject);
}

/** The project a phone names. It never sends a path to a folder, only an id this list gave it. */
export const projectOf = async (id: string): Promise<(PhoneProject & { root: string }) | null> => (await phoneProjects({ copies: true })).find((item) => item.id === id) ?? null;

/** A folder chosen on the phone, or a new one, becomes a project of this Mac. */
export async function openProject(action: z.infer<typeof FolderAction>): Promise<ActResult> {
  try {
    const root = action.do === 'create' ? await createFolder(action.path, action.name) : (await insideHome(action.path)).full;
    const known = (await phoneProjects()).find((item) => item.root === root);
    if (!known) await new ProjectManager().createProject({ rootPath: root });
    const { id, name, folder } = asProject(root);
    return { ok: true, said: action.do === 'create' ? `Made ${name}.` : `Opened ${name}.`, project: { id, name, folder } };
  } catch (error) {
    return no('not_possible', error instanceof FolderProblem || error instanceof PublicError ? error.message : 'That folder could not be opened.');
  }
}

export async function start(input: z.infer<typeof StartSchema>): Promise<ActResult> {
  const project = (await phoneProjects()).find((item) => item.id === input.project);
  if (!project) return no('gone', 'That project is no longer on this Mac.');
  const goal = input.goal && input.mode === 'code' ? { condition: input.prompt, ...(input.hours ? { maxHours: input.hours } : {}) } : undefined;
  const prompt = withFiles(input.prompt, await storeAttachments(input.files ?? []));
  if (input.branch) {
    try {
      await switchBranch(project.root, input.branch.name, input.branch.create);
    } catch (error) {
      return no('not_possible', error instanceof PublicError ? error.message : 'The branch could not be switched.');
    }
  }
  // A request that names no model or thinking takes the phone's defaults from Settings; a blank default is the Mac's own.
  const defaults = phoneDefaults();
  const model = input.model ?? (defaults.model || undefined);
  const effort = requestedEffort(input) ?? defaults.effort;
  const started = await startDetachedRun({ projectRoot: project.root, projectName: project.name, prompt, mode: input.mode, goal, images: input.images, model, effort, ownCopy: input.ownCopy, copyFrom: input.copyFrom, autonomy: phoneAutonomy(), ...(input.agent && input.mode === 'code' ? { agent: input.agent } : {}) });
  return started.ok ? yes('Started.', started.runId) : no(started.refusal ?? 'not_started', started.error);
}

/** The branches of a phone's project, found by the same id the start action uses. Null when the project is gone. */
export async function phoneBranches(projectId: string): Promise<BranchChoice[] | null> {
  const project = (await phoneProjects()).find((item) => item.id === projectId);
  if (!project) return null;
  return (await listBranches(project.root)) ?? [];
}
