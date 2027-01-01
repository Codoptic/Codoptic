import { goalTimeSignal } from './goalTimeLimit';
import { isComparisonSession } from './evalHold';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { askedFor, RESTART_HEADING } from '@/lib/code-space/clarificationAnswers';
import { AgentRuntime } from './agentRuntime';
import { takeLostJobsReport } from './backgroundJobs';
import { closeRunTime, goalTimeLeft, listGoals, loadGoal, updateGoal, updateOwnRecord, type GoalRecord } from './goalStore';
import { isPaused } from './pauseSwitch';
import { takeRestoredApprovals, type ParkedToolCall } from './pendingToolApproval';
import { getRunAbortSignal } from './runAbortRegistry';
import { resolveProviderCredentials } from './run/shared';
import { savedProposals } from './savedProposals';
import { noteAwayRun } from './sessionContinuation';
import { trackRun, untrackRun } from './runClients';
import { readRunRecord } from './runIndex';
import { loadSessionThread } from './sessionThreadStore';
import { runtimeTry } from './improveRun';
import { goalStatusFor, improveId, superviseImprove } from './run/improveDriver';
import { loadState, TERMINAL } from '@/lib/improve/state';

/** Restarts in a row that never completed a turn before a run is left for the person: whatever stops it is not chance. */
export const MAX_RESTARTS_WITHOUT_PROGRESS = 2;

/** How often a rest that a restart interrupted checks whether the person has stopped the goal. */
const REST_LOOK_MS = 30_000;

const RESUME_MESSAGE =
  `${RESTART_HEADING} Carry on from where you were. A command or edit that was in progress may or may not have finished, and a file you were writing may be incomplete. Check what is on disk before you run anything again.`;

/**
 * Starts the Code-mode runs a stopped server left unfinished: goals, and ordinary runs. Each runs again in its own
 * conversation, with no page needed. One that was waiting for an approval starts again too, and asks again: its question went
 * with the old process, so nobody could answer it. A run a person stopped, or one that asked in words, is not started. Pause all
 * holds every restart until it is turned off. Returns the sessions it started.
 */
export async function resumeGoals(
  startedBefore: number,
  run: (goal: GoalRecord, unanswered: ParkedToolCall[]) => Promise<void> = runGoalAgain,
  askForKey: (goal: GoalRecord) => Promise<void> = askOnceForKey,
  improveRun: (goal: GoalRecord) => Promise<void> = runImproveAgain,
): Promise<string[]> {
  if (isPaused()) return [];
  const started: string[] = [];
  for (const goal of await listGoals()) {
    if (goal.updatedAt >= startedBefore) continue;
    // A comparison is a job: the server stopped it, the runs it finished are kept, and nothing starts it again. Started here, its
    // runs have no comparison to report to, so they asked the person inside the throwaway copy.
    if (isComparisonSession(goal.sessionId)) {
      if (goal.status === 'active') await updateOwnRecord(goal, (record) => { record.status = 'stopped'; }).catch(() => undefined);
      continue;
    }
    // An improve goal is the improve loop's: it is never started as an ordinary run in the person's project folder.
    if (goal.goalKind === 'improve') {
      if (await resumeImprove(goal, askForKey, improveRun)) started.push(goal.sessionId);
      continue;
    }
    if (goal.status !== 'active') {
      // A clock a run left open when the server stopped (a goal met, waiting or asleep): closed at its last mark.
      if (goal.runStartedAt || goal.wait) await updateOwnRecord(goal, (record) => closeRunTime(record, record.updatedAt)).catch(() => undefined);
      continue;
    }
    // A run this process is still driving was not cut off; that happens when the switch is turned off after a pause.
    if (goal.runId && isRunLive(goal.runId)) continue;
    const unanswered = goal.runId ? takeRestoredApprovals(goal.runId) : [];
    // The run's own record is marked at every reply, its helpers' included. The goal's is marked only between the main agent's
    // turns, and one turn that hands out a build can last half an hour: that time counted as 27 seconds after a restart.
    const cutOff = goal.runId ? await readRunRecord(goal.runId, () => false) : null;
    const next = await updateOwnRecord(goal, (record) => {
      // The last mark is the last time it was known to be working; the time the server was down is not counted.
      const worked = Math.max(record.updatedAt, cutOff?.updatedAt ?? 0);
      const wait = record.wait;
      if (wait) {
        // A rest or outage wait counts as it did while the server lived, up to its planned end. Time after that was not waited.
        closeRunTime(record, wait.from);
        record.runStartedAt = wait.from;
        closeRunTime(record, Math.min(Date.now(), wait.until));
        // The rest that is still to come is waited out after the restart (finishRestWait).
        if (wait.until > Date.now()) record.wait = wait;
      } else {
        closeRunTime(record, worked);
      }
      // Credited once: a restart marks the record, so a run that then cannot start is not taken for the one that worked.
      if (cutOff && cutOff.turns >= 2 && worked > record.updatedAt) record.restartsWithoutProgress = 0;
      if (goalTimeLeft(record) <= 0) {
        record.status = 'out_of_time';
        record.note = record.kind === 'run'
          ? 'This run used up its working time, so it was not started again.'
          : 'The time you allowed is used up. What was done is kept; set the goal again to go on.';
      } else if (!unanswered.length) {
        // Waiting for an answer is not a failure to get anywhere, however often the Mac is shut down meanwhile.
        record.restartsWithoutProgress += 1;
        if (record.restartsWithoutProgress > MAX_RESTARTS_WITHOUT_PROGRESS) {
          record.status = 'waiting';
          record.note = `The server stopped ${record.restartsWithoutProgress} times in a row before the run got anywhere, so it was not started again. Send a message to go on.`;
        }
      }
    });
    if (next?.status !== 'active') continue;
    // The key is never saved with the request, so a run that was given one with its request cannot go on without the person.
    if (!(await canRunWithoutKey(next))) {
      await updateOwnRecord(next, (record) => {
        record.status = 'waiting';
        record.note = 'The server stopped, and this run needs its API key again. The key was given only with the request and is not kept, so start it again from the page to go on.';
      }).catch(() => undefined);
      // Asked once, with an alert: a second restart does not ask again.
      if (!next.keyAsked) {
        await updateOwnRecord(next, (record) => { record.keyAsked = true; }).catch(() => undefined);
        await askForKey(next).catch((error: unknown) => console.error('[goal] key question not sent', error instanceof Error ? error.message : error));
      }
      continue;
    }
    // The key typed with the request is gone, but the server holds one for this provider: the run goes on with it, and says so.
    if (next.keyTyped && next.request.providerId !== 'local') {
      await updateOwnRecord(next, (record) => {
        record.note = `Resumed with the stored key for ${next.request.providerId}. The key typed with the request was not kept.`;
      }).catch(() => undefined);
    }
    started.push(goal.sessionId);
    void restThenRun(next, unanswered, run).catch((error: unknown) => {
      console.error('[goal] could not start again', error instanceof Error ? error.message : error);
      void updateOwnRecord(next, (record) => {
        if (record.status !== 'active') return;
        record.status = 'waiting';
        record.note = 'The run could not be started again after the server stopped. Send a message to go on.';
      }).catch(() => undefined);
    });
  }
  return started;
}

/**
 * An improve goal after a restart. It runs again when it was active, or when an outage paused its loop (the goal waits, as other
 * goals do). Without a key on the server it waits, and the person is asked once. A loop that ended is not started again.
 */
async function resumeImprove(goal: GoalRecord, askForKey: (goal: GoalRecord) => Promise<void>, improveRun: (goal: GoalRecord) => Promise<void>): Promise<boolean> {
  const loop = await loadState(improveId(goal)).catch(() => null);
  if (loop && TERMINAL.includes(loop.status)) {
    // It ended before the server stopped: the goal shows how it ended, and nothing runs.
    if (goal.status === 'active' || goal.status === 'waiting') {
      await updateGoal(goal.sessionId, (record) => { record.status = goalStatusFor(loop.status); record.note = loop.note; }).catch(() => undefined);
    }
    return false;
  }
  const pausedByOutage = goal.status === 'waiting' && loop?.status === 'paused';
  if (goal.status !== 'active' && !pausedByOutage) return false;
  if (!(await canRunWithoutKey(goal))) {
    await updateGoal(goal.sessionId, (record) => {
      record.status = 'waiting';
      record.note = 'The server stopped, and this improve goal needs its API key again. The key was given only with the request and is not kept. Stop it and start it again from the page to go on.';
    }).catch(() => undefined);
    // Asked once: a second restart does not ask again.
    if (!goal.keyAsked) {
      await updateGoal(goal.sessionId, (record) => { record.keyAsked = true; }).catch(() => undefined);
      await askForKey(goal).catch((error: unknown) => console.error('[goal] key question not sent', error instanceof Error ? error.message : error));
    }
    return false;
  }
  void improveRun(goal).catch((error: unknown) => console.error('[goal] improve goal could not start again', error instanceof Error ? error.message : error));
  return true;
}

/** An improve goal's loop, started again after a restart: one loop per goal, with the same waits as a goal after an outage. */
async function runImproveAgain(goal: GoalRecord): Promise<void> {
  const { projectName, model, providerId } = goal.request;
  await superviseImprove({
    goal,
    runTry: runtimeTry({ projectName, model, providerId, apiKey: '' }),
    session: { id: providerId, model, apiKey: '' } as never,
  });
}

/** Waits out the rest a restart interrupted, then runs the goal again. Nothing runs if the person stopped the goal during the rest. */
async function restThenRun(goal: GoalRecord, unanswered: ParkedToolCall[], run: (goal: GoalRecord, unanswered: ParkedToolCall[]) => Promise<void>): Promise<void> {
  const fresh = await finishRestWait(goal);
  if (fresh) await run(fresh, unanswered);
}

/**
 * Waits out the rest that a stopped server interrupted. The rest counts while it runs, as it did while the server lived. A person
 * stopping the goal ends it early. Null when the goal was stopped, or replaced by another, during the rest.
 */
async function finishRestWait(goal: GoalRecord): Promise<GoalRecord | null> {
  const wait = goal.wait;
  if (!wait) return goal;
  const ours = (record: GoalRecord) => record.runId === goal.runId;
  await updateOwnRecord(goal, (record) => { if (ours(record)) record.runStartedAt = Date.now(); });
  for (let left = wait.until - Date.now(); left > 0; left = wait.until - Date.now()) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(left, REST_LOOK_MS)));
    const current = await loadGoal(goal.sessionId);
    if (!current || current.status !== 'active' || !ours(current)) {
      await updateOwnRecord(goal, (record) => { if (ours(record)) closeRunTime(record); }).catch(() => undefined);
      return null;
    }
  }
  const closed = await updateOwnRecord(goal, (record) => { if (ours(record)) closeRunTime(record, wait.until); });
  return closed && ours(closed) ? closed : null;
}

function isRunLive(runId: string): boolean {
  const signal = getRunAbortSignal(runId);
  return signal !== undefined && !signal.aborted;
}

/** The one question after a restart that needs a key: an alert, through the usual channels. */
async function askOnceForKey(goal: GoalRecord): Promise<void> {
  if (!goal.runId) return;
  const { alertPerson } = await import('@/lib/alerts/service');
  await alertPerson(goal.runId, `Codoptic stopped, and this run needs its ${goal.request.providerId} API key again. The key was typed with the request and is not kept. Start the run from the page to go on.`, 'urgent');
}

/** Whether a run can reach its model without a key from the request: a server key, or a provider that needs none. */
async function canRunWithoutKey(goal: GoalRecord): Promise<boolean> {
  if (goal.request.providerId === 'local') return true;
  const credentials = await resolveProviderCredentials(goal.projectRoot, { providerId: goal.request.providerId, apiKey: '', endpoint: goal.request.endpoint });
  return Boolean(credentials.apiKey);
}

/**
 * The message a run is started again with. A run cut off before its first turn was saved has a conversation that never heard the
 * request: told only to carry on, the agent looked for a task to carry on with in whatever project it found. The request then
 * comes first, as the person wrote it, so a command or skill in it is read again too.
 */
export async function restartMessage(goal: GoalRecord, notes: string[]): Promise<string> {
  const note = [RESUME_MESSAGE, ...notes].filter(Boolean).join('\n\n');
  const asked = askedFor(goal.request.messages)?.trim();
  if (!asked) return note;
  const thread = await loadSessionThread(goal.sessionId, goal.projectRoot).catch(() => null);
  // A command is saved as what it stands for, so its own words are looked for without the command's name.
  const words = asked.startsWith('/') ? asked.replace(/^\S+\s*/, '') || asked : asked;
  const heard = thread?.messages.some((message) => message.role === 'user' && typeof message.content === 'string' && message.content.includes(words));
  return heard ? note : `${asked}\n\n${note}`;
}

async function runGoalAgain(goal: GoalRecord, unanswered: ParkedToolCall[] = []): Promise<void> {
  // Background jobs the restart lost are said to the model once, with the output they had written before it.
  const lost = takeLostJobsReport();
  const proposed = goal.runId && goal.request.autonomy === 'suggest_only' ? (await savedProposals(goal.runId, goal.projectRoot)).map((item) => item.filePath) : [];
  const waiting = proposed.length ? `Changes you proposed before the stop still wait for the person to accept them: ${proposed.join(', ')}. They are not on disk; reading one shows your proposed text. Do not propose them again.` : '';
  const asked = unanswered.length ? `The person had not answered your request to use ${[...new Set(unanswered.map((call) => call.name))].join(' and ')}, so that was not done and nobody declined it. Make the same call again and they will be asked again.` : '';
  const message = await restartMessage(goal, [asked, waiting, lost ?? '']);
  let runId: string | null = null;
  let refused: string | null = null;
  const emit = (event: AgentSSEEvent) => {
    if (!runId && event.type === 'structured_event' && event.event.type === 'run.created' && event.event.runId) {
      runId = event.event.runId;
      // An open page follows a goal by its record; an ordinary run it follows from here.
      if (goal.kind === 'run' && goal.runId) void noteAwayRun({ sessionId: goal.sessionId, fromRunId: goal.runId, runId, text: 'The server restarted, and the run is carrying on from where it was.', startedAt: Date.now(), restarted: true }).catch(() => undefined);
      trackRun(runId, { projectName: goal.request.projectName, headless: false });
    } else if (!runId && event.type === 'agent_error') refused = event.message;
  };
  // The limit follows the goal's record: an outage stops its clock, so the time it first set is not the end (W1 review 2).
  const limit = goalTimeSignal(goal.sessionId, Math.max(1_000, goalTimeLeft(goal)));
  try {
    await new AgentRuntime().run(
      { ...goal.request, goal: undefined, apiKey: '', messages: [...goal.request.messages, { role: 'user', content: message }] },
      emit,
      limit.signal,
      { resumeGoal: true, resumedFrom: goal.runId },
    );
  } finally {
    limit.cancel();
    if (runId) untrackRun(runId);
  }
  if (!runId) throw new Error(refused ?? 'the run did not start');
}
