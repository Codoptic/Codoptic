import type { ProviderSession } from '@/lib/agent/providers';
import { abortableSleep, shortFailure, type CodeAgentLoop, type CodeAgentLoopOptions, type CodeAgentLoopResult } from '../codeAgentLoop';
import type { AgentEventType } from '../events';
import { isOutage, judgeGoal, type GoalVerdict } from '../goalJudge';
import { listRepositoryFiles } from '../repoMap';
import { closeRunTime, goalView, updateGoal, updateRun, type GoalRecord, type GoalStatus } from '../goalStore';
import { faultsForAgent, GOAL_ROUNDS, independentRound, independentSummary } from '../independentTests/round';
import { takeFinishRequest } from '../finishRequest';
import { waitWhilePaused } from '../pauseSwitch';
import type { CodeAgentContext } from '../toolExecutor';
import { ToolBudget } from '../toolBudget';

/** Checks in a row with nothing done in between before the goal is given up as stalled. */
export const MAX_IDLE_CHECKS = 3;

type EmitRuntime = (type: AgentEventType, payload: unknown) => Promise<void>;

async function settle(sessionId: string, status: GoalStatus, note: string | undefined, emitRuntime: EmitRuntime): Promise<void> {
  const goal = await updateGoal(sessionId, (record) => {
    record.status = status;
    record.note = note;
  });
  if (goal) await emitRuntime('goal.updated', goalView(goal));
}

/** Waits between tries while the provider cannot answer, in minutes; the last one repeats until the goal's time is up. */
const OUTAGE_WAITS_MIN = [1, 2, 5, 10, 15];
/** Waits before the check is asked again when every model answered something unusable. Free models have such spells (26 Dec 2026). */
const UNUSABLE_WAITS_MIN = [1, 5, 15, 30];

/**
 * Runs the loop, and waits out a provider that cannot answer (rate limits on every key, a gateway that is down): the
 * conversation is intact, so the loop carries on from the same place. Any other failure is thrown as before.
 */
async function throughOutages<T>(work: () => Promise<T>, again: () => Promise<T>, stopped: () => T, ctx: CodeAgentContext, signal?: AbortSignal, waitUnitMs = 60_000): Promise<T> {
  let failures = 0;
  let next = work;
  for (;;) {
    const startedAt = Date.now();
    try {
      return await next();
    } catch (error) {
      if (signal?.aborted || !isOutage(error)) throw error;
      // It worked for a while before this one, so it is a new outage, not the same one going on.
      if (Date.now() - startedAt > 10 * waitUnitMs) failures = 0;
      const minutes = OUTAGE_WAITS_MIN[Math.min(failures, OUTAGE_WAITS_MIN.length - 1)]!;
      failures += 1;
      const title = `The model provider cannot answer (${shortFailure(error)}). Trying again in ${minutes} min.`;
      await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:outage`, title, phase: 'model_turn', status: 'warning', createdAt: Date.now() } });
      await ctx.emitRuntime('turn.retried', { attempt: failures, waitMs: minutes * waitUnitMs, reason: title });
      await abortableSleep(minutes * waitUnitMs, signal ?? new AbortController().signal).catch(() => undefined);
      if (signal?.aborted) return stopped();
      next = again;
    }
  }
}

/** What the run has done so far, as counts: equal before and after a stretch of work means it did nothing. */
function progressMark(ctx: CodeAgentContext, loop: CodeAgentLoop): string {
  const calls = loop.exportThread().reduce((sum, message) => sum + (message.toolCalls?.filter((call) => call.name !== 'attempt_completion').length ?? 0), 0);
  const written = Array.from(ctx.ledger.values()).reduce((sum, entry) => sum + entry.afterContent.length, 0);
  return `${calls}:${ctx.ledger.size}:${written}`;
}

/**
 * Keeps the agent working until the goal's condition holds. Each time the loop stops, whichever way it stopped, a separate
 * model decides from the run's evidence; when the condition does not hold, the agent goes on in the same conversation with
 * what is missing and a fresh turn budget. It ends when the condition holds, when the person is needed, when time runs out
 * (the run's signal), or when the agent has stopped making progress.
 */
export async function driveToGoal(input: {
  goal: GoalRecord;
  loop: CodeAgentLoop;
  ctx: CodeAgentContext;
  options: CodeAgentLoopOptions;
  session: ProviderSession;
  prompt: string;
  newBudget: () => ToolBudget;
  signal?: AbortSignal;
  judge?: typeof judgeGoal;
  independent?: typeof independentRound;
  /** One minute, except in tests. */
  waitUnitMs?: number;
}): Promise<CodeAgentLoopResult> {
  const { goal, loop, ctx, options, signal } = input;
  const judge = input.judge ?? judgeGoal;
  const work = (start: () => Promise<CodeAgentLoopResult>) =>
    throughOutages(start, () => loop.run(ctx, options), (): CodeAgentLoopResult => ({ completed: false, success: false, summary: 'Run stopped.', stopReason: 'aborted' }), ctx, signal, input.waitUnitMs);
  let result = await work(() => loop.run(ctx, options));
  let idle = 0;
  let mark = '';
  // Kept from the first check: the judge derives the checklist once per goal and reuses it (goalJudge.ts).
  let checklist = goal.checklist;
  for (;;) {
    if (signal?.aborted || result.stopReason === 'aborted') return result;
    if (result.stopReason === 'awaiting_user') {
      await settle(goal.sessionId, 'waiting', 'The agent asked you a question. Your answer continues the goal.', ctx.emitRuntime);
      return result;
    }
    if (takeFinishRequest(ctx.runId)) {
      await settle(goal.sessionId, 'waiting', 'You asked it to stop after its step. Send a message to go on.', ctx.emitRuntime);
      return result;
    }
    if (result.stopReason === 'spend_exhausted') {
      await settle(goal.sessionId, 'failed', result.summary, ctx.emitRuntime);
      return result;
    }
    await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:goal`, title: 'Checking the goal', phase: 'goal_check', status: 'running', createdAt: Date.now() } });
    let verdict: GoalVerdict | null;
    try {
      // Read afresh each time: the judge takes "every module" apart into the files that are there now.
      const projectFiles = await listRepositoryFiles(ctx.root).catch(() => []);
      const check = () => judge(input.session, { condition: goal.condition, request: input.prompt, summary: result.summary, filesChanged: Array.from(ctx.ledger.keys()), messages: loop.exportThread(), projectFiles, checklist }, signal);
      verdict = await throughOutages(check, check, () => null, ctx, signal, input.waitUnitMs);
      for (const minutes of UNUSABLE_WAITS_MIN) {
        if (verdict || signal?.aborted) break;
        const waitMs = minutes * (input.waitUnitMs ?? 60_000);
        await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:goal`, title: `The goal could not be checked yet. Trying again in ${minutes} min.`, phase: 'goal_check', status: 'warning', createdAt: Date.now() } });
        await abortableSleep(waitMs, signal ?? new AbortController().signal).catch(() => undefined);
        if (!signal?.aborted) verdict = await throughOutages(check, check, () => null, ctx, signal, input.waitUnitMs);
      }
    } catch (error) {
      if (signal?.aborted) return { ...result, stopReason: 'aborted' };
      throw error;
    }
    if (signal?.aborted) return { ...result, stopReason: 'aborted' };
    if (!verdict) {
      await settle(goal.sessionId, 'waiting', 'The goal could not be checked: no model gave a usable answer. Send a message to try again.', ctx.emitRuntime);
      return result;
    }
    let checked = verdict;
    let sendBack: string | undefined;
    let gaveUp = false;
    // The judge reads what the agent showed it, tests the agent wrote included. Before "met" counts, someone who saw neither checks
    // the result against the request.
    if (checked.met) {
      const second = await (input.independent ?? independentRound)(ctx, { session: input.session, prompt: input.prompt, condition: goal.condition, answer: result.summary, signal });
      if (signal?.aborted) return { ...result, stopReason: 'aborted' };
      if (second?.result.status === 'failed') {
        sendBack = faultsForAgent(second.result);
        gaveUp = second.rounds > GOAL_ROUNDS;
        checked = { ...checked, met: false, reason: `${independentSummary(second.result)}. ${second.result.faults.map((fault) => fault.why).join(' ')}`.slice(0, 2_000) };
      }
    }
    if (checked.checklist && !checklist) checklist = checked.checklist;
    const now = progressMark(ctx, loop);
    idle = now === mark ? idle + 1 : 0;
    mark = now;
    const stalled = !checked.met && idle >= MAX_IDLE_CHECKS - 1;
    const record = await updateGoal(goal.sessionId, (current) => {
      current.checks.push({ at: Date.now(), met: checked.met, reason: checked.reason });
      current.checkCount += 1;
      if (checklist && !current.checklist) current.checklist = checklist;
      if (checked.met) current.status = 'met';
      else if (stalled) {
        current.status = 'stalled';
        current.note = `The agent stopped making progress: ${MAX_IDLE_CHECKS} checks in a row with no work between them.`;
      } else if (gaveUp) {
        current.status = 'stalled';
        current.note = `After ${GOAL_ROUNDS} rounds of fixes the independent check still finds something wrong. Send a message to go on.`;
      }
    });
    if (record) await ctx.emitRuntime('goal.updated', goalView(record));
    if (checked.met) return result;
    if (stalled) return { ...result, success: false, summary: `The goal is not met, and I stopped making progress on it. Still missing: ${checked.reason}` };
    if (gaveUp) return { ...result, success: false };
    // A new round waits while Pause all is on; a stop still ends it.
    await waitWhilePaused(signal).catch(() => undefined);
    options.budget = input.newBudget();
    result = await work(() => loop.continueWith(
      sendBack ?? `The goal is not met yet, so the run goes on. The condition: ${goal.condition}\n\nA separate check of what your tools returned found: ${checked.reason}\n\nDo what is missing, run what proves it, then call attempt_completion again. If something only the person can decide or provide is in the way, ask with ask_clarifying_questions.`,
      ctx,
      options,
    ));
  }
}

/** The goal's last word when a run ends. One the driver already settled is left alone. */
export async function closeGoalRun(sessionId: string, runId: string, signal: AbortSignal | undefined, emitRuntime: EmitRuntime, failure?: string): Promise<void> {
  const goal = await updateGoal(sessionId, (record) => {
    if (record.runId !== runId) return;
    closeRunTime(record);
    if (record.status !== 'active') return;
    if (signal?.aborted && signal.reason?.name === 'TimeoutError') {
      record.status = 'out_of_time';
      record.note = 'The time you allowed is used up. What was done is kept; set the goal again to go on.';
    } else if (signal?.aborted) {
      record.status = 'stopped';
      record.note = 'You stopped the run.';
    } else {
      // An error (a model that refused, a lost connection) ends the run, not the goal: as 'failed' it could not be picked up
      // again, and the next message started an ordinary run instead (goal-long2, 26 Dec 2026, 100 minutes in).
      record.status = 'waiting';
      record.note = failure ? `The run stopped on an error: ${failure.replace(/[.\s]+$/, '')}. Send a message to go on.` : 'The run ended before the goal was checked. Send a message to go on.';
    }
  });
  if (goal && goal.runId === runId) await emitRuntime('goal.updated', goalView(goal));
}

/** An ordinary run's record ends with the run. A run that ended on its own is not started again; a stopped one stays stopped. */
export async function closeRunRecord(sessionId: string, runId: string, stopped: boolean): Promise<void> {
  await updateRun(sessionId, (record) => {
    if (record.runId !== runId || record.status !== 'active') return;
    closeRunTime(record);
    record.status = stopped ? 'stopped' : 'done';
  }).catch(() => undefined);
}
