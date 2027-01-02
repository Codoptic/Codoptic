import { LONG_OUTAGE_MIN, LONG_OUTAGE_WAIT_MIN, OUTAGE_WAITS_MIN } from '../outageWaits';
import type { ProviderSession } from '@/lib/agent/providers';
import { abortableSleep, shortFailure, type CodeAgentLoop, type CodeAgentLoopOptions, type CodeAgentLoopResult } from '../codeAgentLoop';
import type { AgentEventType } from '../events';
import { askedPoints, goalChecklist, isOutage, isPermanentQuota, judgeGoal, reasonSaysStillFails, type GoalVerdict } from '../goalJudge';
import { providerFailureKind } from '@/lib/agent/providers/retry';
import { listRepositoryFiles } from '../repoMap';
import { closeRunTime, goalTimeLeft, goalView, loadGoal, neverChecked, startRunClock, updateGoal, updateRun, type GoalRecord, type GoalStatus } from '../goalStore';
import type { GoalBlockFacts } from '../missionStore';
import { MID_CHECK_EVERY_MIN, startMidRunWatch, type LookAtRun, type MidRunWatch } from './midRunWatch';
import { commandRunning } from './commandBusy';
import { checkNote, memoryNote, nextStuck, offerAgentNote, stuckNote, type StuckState } from './runNotes';
import { removeStaleCopies } from '../mission/checkCopy';
import { checkVerdict, faultsForAgent, GOAL_ROUNDS, independentRound, independentSummary, openPoint } from '../independentTests/round';
import { doubtfulFinish, failureSignature } from '../goalFinish';
import { noChecksAsked } from '../independentTests/skipRule';
import { takeFinishRequest } from '../finishRequest';
import { waitWhilePaused } from '../pauseSwitch';
import type { CodeAgentContext } from '../toolExecutor';
import { ToolBudget } from '../toolBudget';
import { holdingWrites } from '../evalHold';
import { backgroundJobsOfRun } from '../backgroundJobs';
import { helpersForRun } from '../helperBoard';

/** Checks in a row with nothing done in between before the goal waits and then tries another way. */
export const MAX_IDLE_CHECKS = 3;
/** Times in a row the agent may say it could not finish before it starts again without its earlier attempts in view. */
export const MAX_GIVE_UPS = 2;

/**
 * How long a goal that is not getting further rests before it tries another way, in minutes; the last one repeats. It is never given
 * up: the person decided a goal ends when it is met (26 Dec 2026). The rests keep a goal that cannot be met from burning quota. The
 * first time it tries the other way at once: nothing outside changes while it rests, and a small task sat still for five of its
 * fourteen minutes (2 January 2027).
 */
const STALL_RESTS_MIN = [0, 5, 15, 30, 60, 180, 360];

/** The person's own words ask for work that goes on until something is so, or does not stop. "Hide the button until the form is valid" does not. */
export const asksToGoOn = (request: string): boolean => /\b(?:keep|continue|go\s+on|carry\s+on|work|repeat|retry|loop|try|iterate)\b[^.?!\n]{0,60}\buntil\b|\bkeep\s+(?:going|working|trying|at\s+it)\b|\b(?:do\s+not|don['’]t|never|without)\s+stop\w*|\b(?:non-?stop|overnight|as\s+long\s+as\s+it\s+takes|continuously|indefinitely)\b|\b(?:work|working|continue|go\s+on|run\s+(?:it|this))\b[^.?!\n]{0,40}\bfor\s+(?:\w+\s+){0,2}hours\b/i.test(request);

type EmitRuntime = (type: AgentEventType, payload: unknown) => Promise<void>;

/** Sets the goal's status, when the goal still belongs to this run: a driver that outlived its run must not write into a newer goal (G17). */
async function settle(sessionId: string, status: GoalStatus, note: string | undefined, emitRuntime: EmitRuntime, runId: string): Promise<void> {
  const goal = await updateGoal(sessionId, (record) => {
    if (record.runId !== runId) return;
    record.status = status;
    record.note = note;
  });
  if (goal && goal.runId === runId) await emitRuntime('goal.updated', goalView(goal));
}

/** Ends the rest or outage wait the goal was in, so a restart does not go on waiting for one that is over. */
async function clearWait(sessionId: string, runId: string): Promise<void> {
  await updateGoal(sessionId, (current) => { if (current.runId === runId) current.wait = undefined; }).catch(() => undefined);
}

/** Minutes of one outage after which the person is told once. The run never gives up on its own: it then tries once an hour. */
/**
 * The longest of those waits when no key has the model just now (a 404). Being refused costs nothing and such a model comes and goes
 * within minutes, so half an hour between tries loses work: one run lost 93 of its 105 minutes that way (31 Dec 2026). It is as long
 * as the key pool skips a key that answered 404. The same holds after a step that already spaced its own tries over half an hour.
 */
const SHORT_WAIT_MIN = 5;
/**
 * For the first half hour such a model is asked more often still: of 22 waits of one to five minutes in the hard benchmark of
 * 1 January 2027, another run on the same gateway was answered during 15, in 12 of them within 20 seconds of the start.
 */
const MISSING_WAITS_MIN = [1 / 3, 2 / 3, 1];
const MISSING_SOON_MIN = 30;
/** Waits before the check is asked again when every model answered something unusable. Free models have such spells (26 Dec 2026). */
const UNUSABLE_WAITS_MIN = [1, 5];

/** Runs of the independent check in a row that may not settle before the goal ends for a person to look at. */
export const CHECK_ATTEMPTS = 2;

/** A check refused for now: a rate limit, a busy gateway, or a timeout. It can settle later, so the goal rests and asks again. */
export function transientCheck(reason: string): boolean {
  return rateLimited(reason) || /timed? ?out/i.test(reason);
}

/**
 * Refused because the provider is full. That always clears by itself, so the goal asks again for as long as it takes (the person's
 * choice, 29 Dec 2026). A timeout can be the check's own fault and an account without credit needs the person, so neither counts.
 */
export function rateLimited(reason: string): boolean {
  return /\b429\b|too many requests|rate limit|\b503\b/i.test(reason) && !isPermanentQuota({ message: reason });
}

/**
 * How often one complaint of the independent check goes back to the agent. The long run of 2 January 2027 spent its last fifty minutes on
 * three that were wrong; a true one that is still there after this many attempts needs the person as well.
 */
const COMPLAINT_TURNS = 3;
/**
 * One that rests on a sentence of a document goes back once. Of ten such complaints that were tried on the original project eight were wrong,
 * one of them cost 24 hidden tests, and in a trial the agent put both true ones right at the first asking in 7 of 7 runs (3 January 2027).
 */
const DOCUMENT_COMPLAINT_TURNS = 1;
const turnsOf = (fault: { point: { passage?: string } }) => (fault.point.passage ? DOCUMENT_COMPLAINT_TURNS : COMPLAINT_TURNS);
/** The same other failure in a row (a request the provider refuses, a fault in this code) before the goal stops and waits for the person. */
const MAX_OTHER_FAILURES = 3;
/** Any other failures in a row, however different. */
const MAX_FAILURES_OF_ALL_KINDS = 12;
/** Minutes between those tries; the last one repeats. */
const OTHER_WAITS_MIN = [1, 5, 15];

/**
 * No model can be had now, but may be later: NVIDIA answers 404 on every key while a deployment is down, and a pool whose keys are all
 * resting recovers by itself. An account without credit does not.
 */
function comesBack(error: unknown): boolean {
  if (isPermanentQuota(error)) return false;
  return isOutage(error) || providerFailureKind(error) === 'model_missing' || (error as { code?: string } | null)?.code === 'key_pool_exhausted';
}

export interface OutagePolicy {
  signal?: AbortSignal;
  /** One minute, except in tests. */
  waitUnitMs?: number;
  /** Told once when the outage has lasted `tellAfterMin` minutes (a goal: six hours; an ordinary or waking run: at once). */
  tellLong?: (note: string) => Promise<void>;
  tellAfterMin?: number;
  /** From this many minutes of one outage on, the wait is `LONG_OUTAGE_WAIT_MIN` (a goal). Never for an ordinary run. */
  longAfterMin?: number;
  /** Any failure that is not an outage ends the run at once: the person is there to see it (an ordinary run). */
  onlyOutages?: boolean;
  /** When the model last answered. A try that got an answer began a new outage; without this, one that took over ten minutes counts as such. */
  lastReplyAt?: () => number;
  /** A failure that waiting cannot clear for this caller: it ends the work at once. */
  givesUp?: (error: unknown) => boolean;
  refused?: () => void;
  /** Stops the goal's clock for an outage wait, and starts it again after (W1: outage waiting is not working time). */
  outage?: { begin(): Promise<void>; end(): Promise<void> };
}

/**
 * Runs the loop, and waits out a provider that cannot answer (rate limits on every key, a gateway that is down): the
 * conversation is intact, so the loop carries on from the same place. Any other failure is tried again a few times, since a goal
 * runs with nobody watching; `refused` is called first when the provider would not take the request as it is.
 */
export async function throughOutages<T>(work: () => Promise<T>, again: () => Promise<T>, stopped: () => T, ctx: CodeAgentContext, policy: OutagePolicy = {}): Promise<T> {
  const { signal, waitUnitMs = 60_000, tellLong, tellAfterMin = LONG_OUTAGE_MIN, longAfterMin = LONG_OUTAGE_MIN, onlyOutages = false, givesUp, refused, lastReplyAt, outage } = policy;
  let failures = 0;
  let others = 0;
  let alike = 0;
  let lastFailure = '';
  let told = false;
  let waited = 0;
  let next = work;
  for (;;) {
    const startedAt = Date.now();
    try {
      return await next();
    } catch (error) {
      if (signal?.aborted || (error as { name?: string } | null)?.name === 'AbortError' || isPermanentQuota(error) || givesUp?.(error)) throw error;
      // It worked for a while before this one, so it is a new outage, not the same one going on.
      // A step waits by itself for half an hour before it hands an outage over, so how long it took says nothing.
      const tookMin = (Date.now() - startedAt) / waitUnitMs;
      // A fault of our own code comes after a reply each time, so a reply does not show that it is over: counted afresh, one was tried
      // again every minute without end (2 January 2027). A failure of the provider carries a status or a kind that comes back.
      const ours = !comesBack(error) && (error as { status?: number } | null)?.status === undefined;
      if (ours || !lastReplyAt ? tookMin > 10 : lastReplyAt() >= startedAt) {
        failures = 0;
        others = 0;
        alike = 0;
        waited = 0;
        told = false;
      }
      if (!comesBack(error)) {
        const status = (error as { status?: number } | null)?.status;
        if (onlyOutages || status === 401 || status === 402 || status === 403 || (others += 1) > MAX_FAILURES_OF_ALL_KINDS) throw error;
        // A week of work does not end on three faults that have nothing to do with each other.
        const failure = shortFailure(error).replace(/\d+/g, '');
        alike = failure === lastFailure ? alike + 1 : 1;
        lastFailure = failure;
        if (alike > MAX_OTHER_FAILURES) throw error;
        const waitMs = OTHER_WAITS_MIN[Math.min(alike, OTHER_WAITS_MIN.length) - 1]! * waitUnitMs;
        if (status === 400 || status === 413 || status === 422) refused?.();
        await ctx.emitRuntime('turn.retried', { attempt: others, waitMs, reason: shortFailure(error) });
        await abortableSleep(waitMs, signal ?? new AbortController().signal).catch(() => undefined);
        if (signal?.aborted) return stopped();
        next = again;
        continue;
      }
      if (lastReplyAt) waited += tookMin;
      const long = waited >= longAfterMin;
      if (waited >= tellAfterMin && !told) {
        told = true;
        await tellLong?.(waited < 60 ? `The model provider cannot answer (${shortFailure(error)}). The work goes on by itself when it can.` : `The model provider has not answered for ${Math.round(waited / 60)} hours (${shortFailure(error)}). The work goes on by itself when it can.`).catch(() => undefined);
      }
      const usual = OUTAGE_WAITS_MIN[Math.min(failures, OUTAGE_WAITS_MIN.length - 1)]!;
      const missing = providerFailureKind(error) === 'model_missing';
      const short = missing || (lastReplyAt !== undefined && tookMin > 10);
      const soon = missing && waited < MISSING_SOON_MIN ? MISSING_WAITS_MIN[Math.min(failures, MISSING_WAITS_MIN.length - 1)] : undefined;
      const minutes = long ? LONG_OUTAGE_WAIT_MIN : soon ?? (short ? Math.min(usual, SHORT_WAIT_MIN) : usual);
      failures += 1;
      waited += minutes;
      const title = `The model provider cannot answer (${shortFailure(error)}). Trying again in ${minutes < 1 ? `${Math.round(minutes * 60)} s` : `${minutes} min`}.`;
      await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:outage`, title, phase: 'model_turn', status: 'warning', createdAt: Date.now() } });
      await ctx.emitRuntime('turn.retried', { attempt: failures, waitMs: minutes * waitUnitMs, reason: title });
      await outage?.begin();
      await abortableSleep(minutes * waitUnitMs, signal ?? new AbortController().signal).catch(() => undefined);
      await outage?.end();
      if (signal?.aborted) return stopped();
      next = again;
    }
  }
}

/** Minutes of running work before a check-in, then every WORK_CHECK_EVERY_MIN minutes from the second one. */
export const WORK_CHECK_INS_MIN = [30, 60];
const WORK_CHECK_EVERY_MIN = 120;

/** A command that has printed nothing for this long no longer holds the goal: it may be a server, which never ends. */
const JOB_QUIET_MIN = 3;
/** Nor does one that goes on printing past this. */
const JOB_WAIT_MAX_MIN = 30;
/** A helper that has made no step for this long no longer holds the goal either: it hangs. */
const HELPER_QUIET_MIN = 90;

export interface RunningWork {
  jobs: string[];
  helpers: string[];
  /** Characters the jobs have printed so far: when it stops growing, they are quiet. */
  printed?: number;
}

/** The background commands and helpers of a run that are still at work. */
export function runningWork(runId: string): RunningWork {
  const running = backgroundJobsOfRun(runId).filter((job) => !job.done);
  const jobs = running.map((job) => `command ${job.jobId}: ${job.command.slice(0, 80)}`);
  const helpers = (helpersForRun(runId)?.views() ?? []).filter((view) => view.state === 'running' && (view.quietMinutes ?? 0) < HELPER_QUIET_MIN).map((view) => `helper ${view.id}`);
  return { jobs, helpers, printed: running.reduce((sum, job) => sum + (job.totalChars ?? job.output.length), 0) };
}

/**
 * The goal is not judged while a background command or helper of its run is still at work: the judge would read a result that is
 * not in yet. A helper is waited for until it ends, or has done nothing for an hour and a half. A command is waited for while it prints, up to a limit: a development server
 * never ends. A check-in says so at 30 minutes, at an hour, then every two hours.
 */
export async function waitForRunningWork(ctx: CodeAgentContext, options: { signal?: AbortSignal; unitMs: number; work?: (runId: string) => RunningWork }): Promise<'clear' | 'aborted'> {
  const work = options.work ?? runningWork;
  const started = Date.now();
  const poll = Math.max(1, Math.min(15_000, options.unitMs / 4));
  let checkIns = 0;
  let printed = -1;
  let printedAt = started;
  for (;;) {
    const current = work(ctx.runId);
    if ((current.printed ?? 0) !== printed) {
      printed = current.printed ?? 0;
      printedAt = Date.now();
    }
    const jobsHold = Date.now() - printedAt < JOB_QUIET_MIN * options.unitMs && Date.now() - started < JOB_WAIT_MAX_MIN * options.unitMs;
    const items = [...(jobsHold ? current.jobs : []), ...current.helpers];
    if (!items.length) return 'clear';
    if (options.signal?.aborted) return 'aborted';
    const minutes = (Date.now() - started) / options.unitMs;
    const nextDue = checkIns === 0 ? WORK_CHECK_INS_MIN[0]! : checkIns === 1 ? WORK_CHECK_INS_MIN[1]! : WORK_CHECK_INS_MIN[1]! + WORK_CHECK_EVERY_MIN * (checkIns - 1);
    if (minutes >= nextDue) {
      checkIns += 1;
      const title = `Still waiting for ${items.length} background ${items.length === 1 ? 'item' : 'items'} before judging the goal (${Math.round(minutes)} min): ${items.slice(0, 3).join('; ')}`;
      await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:work`, title, phase: 'goal_check', status: 'running', createdAt: Date.now() } });
    }
    await abortableSleep(poll, options.signal ?? new AbortController().signal).catch(() => undefined);
  }
}

/** Outage waiting left out of the goal's time, up to this much in all: an endless outage must not end a goal without any work (W1). */
export const OUTAGE_NOT_COUNTED_MAX_MS = 6 * 60 * 60_000;

/** The goal's facts for the mission block, read from the clock as it is now. */
export function goalBlockFacts(record: GoalRecord, now = Date.now()): GoalBlockFacts {
  const leftMs = Math.max(0, goalTimeLeft(record, now));
  const unmet = record.mission?.unmet;
  return {
    maxMs: record.maxMs,
    usedMs: Math.max(0, record.maxMs - leftMs),
    leftMs,
    outageMs: record.outageMs ?? 0,
    doneWhen: (record.checklist ?? []).map((text, index) => ({ text, state: unmet === undefined ? 'waiting' : unmet.includes(index + 1) ? 'open' : 'shown' })),
    checks: (record.mission?.checks ?? []).map((check) => ({ command: check.command, result: check.last?.result })),
  };
}

/** Requirements not yet shown: the judge's open list, and the things found on the way that are still open. */
export function openRequirementCount(record: GoalRecord | null): number {
  return (record?.mission?.unmet ?? [1]).length + (record?.mission?.items.filter((item) => item.state === 'open').length ?? 0);
}

/** What an agent that stopped short is told: the tests that fail, when a run of them says so. Its own words back to it moved nothing (mission 5). */
function unfinished(loop: CodeAgentLoop, summary: string): string {
  const failing = loop.failingTests();
  return failing ? `you stopped before it was finished, and ${failing}.` : `You said it is not finished: ${summary.trim()}`.slice(0, 2_000);
}

const AFRESH = 'You are starting this again with a clear view: the earlier conversation is only summed up above, and what was tried in it did not get further. Do not rely on what it concluded. Run the checks, take one failure, read the code it goes through, and fix its cause before you look at the next. If a part of the code cannot be made right, write that part again in a simpler way.\n\n';

/** What the run has done so far, as counts: equal before and after a stretch of work means it did nothing. */
export function progressMark(ctx: CodeAgentContext, loop: CodeAgentLoop): string {
  if (ctx.goalEvidence) return ctx.goalEvidence.progress();
  const calls = loop.exportThread().reduce((sum, message) => sum + (message.toolCalls?.filter((call) => call.name !== 'attempt_completion').length ?? 0), 0);
  const written = Array.from(ctx.ledger.values()).reduce((sum, entry) => sum + entry.afterContent.length, 0);
  return `${calls}:${ctx.ledger.size}:${written}`;
}

/**
 * Keeps the agent working until the goal's condition holds. Each time the loop stops, whichever way it stopped, a separate
 * model decides from the run's evidence; when the condition does not hold, the agent goes on in the same conversation with
 * what is missing and a fresh turn budget. It ends when the condition holds, when the person is needed, or when a time they set
 * runs out (the run's signal). An agent that gets no further rests, then has to try another way.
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
  /** How the run stood when it became a goal, for one that began as an ordinary run. */
  first?: CodeAgentLoopResult;
  independent?: typeof independentRound;
  /** Ordinary work that became a goal by its length. Nobody set it to go on until it is met, so when another way did not help either it ends and says what is missing. */
  byLength?: boolean;
  /** Tells the person, once each time it gets stuck. */
  tellStuck?: (runId: string, note: string) => Promise<void>;
  /** One minute, except in tests. */
  waitUnitMs?: number;
  /** What is still at work in the run, except in tests. */
  runningWork?: (runId: string) => RunningWork;
}): Promise<CodeAgentLoopResult> {
  const { goal, loop, ctx, options, signal } = input;
  const judge = input.judge ?? judgeGoal;
  const tellLong = input.tellStuck && ((note: string) => input.tellStuck!(ctx.runId, note));
  const unit = input.waitUnitMs ?? 60_000;
  // The goal as the mission block reads it. Refreshed at each change of its clock, checks and list, so the block is current when written.
  let live: GoalRecord = goal;
  const refreshLive = async () => {
    const fresh = await loadGoal(goal.sessionId).catch(() => null);
    if (fresh && fresh.runId === ctx.runId) live = fresh;
  };
  // An outage clock a run left open when it was cut off: its time is unknown, so it is not counted, and the run starts its clock afresh.
  await updateGoal(goal.sessionId, (record) => { if (record.runId === ctx.runId) record.outage = undefined; }).catch(() => undefined);
  await refreshLive();
  // Copies a crashed run left behind are removed when this run starts (W1 review 6).
  await removeStaleCopies(ctx.root).catch(() => 0);
  if (options.mission) options.mission = { ...options.mission, limits: { ...options.mission.limits, goal: () => goalBlockFacts(live) } };
  // Outage waiting stops the goal's clock, so the person's hours are spent on work (W1). Capped, so a provider that never answers ends the goal.
  const outageClock = {
    begin: async () => {
      const saved = await updateGoal(goal.sessionId, (record) => {
        if (record.runId !== ctx.runId || record.status !== 'active' || record.outage || (record.outageMs ?? 0) >= OUTAGE_NOT_COUNTED_MAX_MS) return;
        closeRunTime(record);
        record.outage = { from: Date.now() };
      }).catch(() => null);
      if (saved?.runId === ctx.runId) live = saved;
    },
    end: async () => {
      const saved = await updateGoal(goal.sessionId, (record) => {
        if (record.runId !== ctx.runId || !record.outage) return;
        record.outageMs = (record.outageMs ?? 0) + Math.max(0, Date.now() - record.outage.from);
        record.outage = undefined;
        if (record.status === 'active') startRunClock(record);
      }).catch(() => null);
      if (saved?.runId === ctx.runId) live = saved;
    },
  };
  // While the agent works, the goal is looked at beside it (W1 point 1): a check about every 30 minutes when something changed, and
  // sooner when requirements moved. Quiet notes only: the agent is never stopped, and the judge still runs when it stops.
  const watchedAt = Date.now();
  let lastMark = '';
  let movedAt = Date.now();
  let stuckNoted = false;
  let timeNoted = 0;
  let stuckState: StuckState | undefined;
  const lookAtRun = async (): Promise<LookAtRun> => {
    const record = await loadGoal(goal.sessionId).catch(() => null);
    const items = record?.mission?.items ?? [];
    const shown = record?.mission?.unmet && record.checklist ? record.checklist.length - record.mission.unmet.length : 0;
    return { mark: progressMark(ctx, loop), shape: items.filter((item) => item.state !== 'open').length + shown };
  };
  const tick = async (look: LookAtRun) => {
    await refreshLive();
    const now = Date.now();
    if (look.mark !== lastMark) {
      lastMark = look.mark;
      movedAt = now;
      stuckNoted = false;
    } else if (!stuckNoted && (now - movedAt) / unit >= MID_CHECK_EVERY_MIN) {
      stuckNoted = true;
      await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:watch`, title: `Nothing has changed for ${MID_CHECK_EVERY_MIN} min. The agent keeps going; the goal is judged when it stops.`, phase: 'goal_check', status: 'warning', createdAt: now } });
    }
    if (live.maxMs > 0) {
      const facts = goalBlockFacts(live, now);
      const share = facts.leftMs / live.maxMs;
      const level = share <= 0.1 ? 2 : share <= 0.25 ? 1 : 0;
      if (level > timeNoted) {
        timeNoted = level;
        const title = `${level === 2 ? 'A tenth' : 'A quarter'} of the goal's time is left (${Math.round(facts.leftMs / unit)} min). No new long work is to be started.`;
        await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:time`, title, phase: 'goal_check', status: 'warning', createdAt: now } });
        // The agent hears it too, between two turns, as a note from Codoptic (not the person's words).
        const note = checkNote({ failed: [], passed: [], unchecked: [], openRequirements: 1, timeLine: title });
        if (note) offerAgentNote(ctx.runId, note, 'time');
      }
    }
  };
  const watchWhileWorking = async (): Promise<MidRunWatch> => startMidRunWatch({
    unit,
    start: await lookAtRun(),
    look: lookAtRun,
    tick,
    // A check beside the work waits while the agent's own command runs (W1 review 5).
    busy: () => commandRunning(ctx.runId),
    check: async (checkSignal) => {
      const raw = await ctx.mission?.watchCheck(checkSignal);
      if (!raw?.ran) return;
      const found = { ...raw, unchecked: raw.unchecked ?? [] };
      const minutesNow = Math.round((Date.now() - watchedAt) / unit);
      // Said in words that show it is a copy: a copy's result is not the goal's result (W1 review 5).
      const title = found.failed.length
        ? `At ${minutesNow} min, in a copy while the agent works, ${found.failed.join(', ')} ${found.failed.length === 1 ? 'fails' : 'fail'}. The agent keeps working; the goal is judged when it stops.`
        : found.passed.length
          ? `At ${minutesNow} min, in a copy while the agent works, ${found.passed.join(', ')} ${found.passed.length === 1 ? 'passes' : 'pass'} so far. The agent keeps working.`
          : `At ${minutesNow} min, nothing could be run yet to check the goal. The agent keeps working.`;
      const unchecked = found.unchecked.length ? ` Could not be checked beside the work: ${found.unchecked.join(', ')}.` : '';
      await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:watch`, title: `${title}${unchecked}`, phase: 'goal_check', status: found.failed.length ? 'warning' : 'running', createdAt: Date.now() } });
      // The agent hears what the check found, but only when it differs from the last note (information, not a demand).
      const look = await lookAtRun();
      const open = openRequirementCount(await loadGoal(goal.sessionId).catch(() => null));
      const note = checkNote({ failed: found.failed, passed: found.passed, unchecked: found.unchecked, openRequirements: open });
      if (note) offerAgentNote(ctx.runId, note, 'check');
      // The same words every time, so the run hears them once (offerAgentNote leaves out a repeat).
      if (note) offerAgentNote(ctx.runId, memoryNote(), 'memory');
      // Stuck: the same checks fail at two looks in a row, and nothing new was shown in between (the agent did work, or the checks would not run).
      const stuck = nextStuck(stuckState, found.failed, look.shape);
      stuckState = stuck.state;
      if (stuck.stuck) {
        await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:stuck`, title: `${found.failed.join(', ')} failed at the last two checks, and nothing new has been shown since. The agent is told, and goes on.`, phase: 'goal_check', status: 'warning', createdAt: Date.now() } });
        offerAgentNote(ctx.runId, stuckNote(found.failed), 'stuck');
      }
    },
  });
  const work = async (start: () => Promise<CodeAgentLoopResult>): Promise<CodeAgentLoopResult> => {
    const watch = await watchWhileWorking();
    try {
      return await throughOutages(start, () => loop.run(ctx, options), (): CodeAgentLoopResult => ({ completed: false, success: false, summary: 'Run stopped.', stopReason: 'aborted' }), ctx, { signal, waitUnitMs: input.waitUnitMs, tellLong, refused: () => loop.startAfresh(), lastReplyAt: () => loop.lastReplyAt, outage: outageClock });
    } finally {
      await watch.stop();
    }
  };
  let result = input.first ?? (await work(() => loop.run(ctx, options)));
  // Carried over from the run before: a goal that slept and woke, or was restarted, is as stuck as it was.
  let { idle, rests, mark, giveUps } = goal.stall ?? { idle: 0, rests: 0, mark: '', giveUps: 0 };
  // The failing reason of the last check, kept so that the same one again counts as no progress (Q3.7).
  let lastSig = goal.stall?.sig ?? '';
  // Doubtful finishes sent back so far: one return, then the goal waits for a look (Q3.5).
  let doubts = goal.doubts ?? 0;
  // Complaints of the independent check that went back, by point. One that is still there after COMPLAINT_TURNS is left for the person.
  let complaints = goal.complaints ?? {};
  // What the person asked for, for quoting when a finish is doubtful.
  const askedText = `${goal.condition}\n${input.prompt}`;
  // Kept from the first check: the judge derives the checklist once per goal and reuses it (goalJudge.ts).
  let checklist = goal.checklist;
  let unsettledNow = goal.unsettled;
  // Unsettled points the request does not ask for: asked about once, never sent back.
  const notAsked = new Set<string>();
  for (;;) {
    if (signal?.aborted || result.stopReason === 'aborted') return result;
    if (result.stopReason === 'awaiting_user') {
      await settle(goal.sessionId, 'waiting', 'The agent asked you a question. Your answer continues the goal.', ctx.emitRuntime, ctx.runId);
      return result;
    }
    if (result.stopReason === 'asleep') {
      await settle(goal.sessionId, 'asleep', result.summary, ctx.emitRuntime, ctx.runId);
      return result;
    }
    if (takeFinishRequest(ctx.runId)) {
      await settle(goal.sessionId, 'waiting', 'You asked it to stop after its step. Send a message to go on.', ctx.emitRuntime, ctx.runId);
      return result;
    }
    if (result.stopReason === 'spend_exhausted' || result.stopReason === 'budget_used') {
      // Waiting, not failed: the next message goes on with this goal, its list and its judge. As failed it became an ordinary run.
      await settle(goal.sessionId, 'waiting', result.summary, ctx.emitRuntime, ctx.runId);
      return result;
    }
    // The judge waits for background commands and helpers of this run: it must read their results, not what came before them.
    if ((await waitForRunningWork(ctx, { signal, unitMs: input.waitUnitMs ?? 60_000, work: input.runningWork })) === 'aborted') return { ...result, stopReason: 'aborted' };
    await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:goal`, title: 'Checking the goal', phase: 'goal_check', status: 'running', createdAt: Date.now() } });
    let verdict: GoalVerdict | null;
    // The mission's own checks come first: while one fails nothing is met, and the judge would only say so again.
    const checks = await ctx.mission?.check(progressMark(ctx, loop), signal);
    if (signal?.aborted) return { ...result, stopReason: 'aborted' };
    const news = ctx.mission?.takeNews();
    checklist = (ctx.mission && (await loadGoal(goal.sessionId))?.checklist) ?? checklist;
    await ctx.goalEvidence?.noteFiles(ctx.root, ctx.ledger);
    await ctx.goalEvidence?.saved();
    try {
      // Read afresh each time: the judge takes "every module" apart into the files that are there now.
      const projectFiles = await listRepositoryFiles(ctx.root).catch(() => []);
      const unsettled = unsettledNow?.points;
      const check = () => judge(input.session, { condition: goal.condition, request: input.prompt, summary: result.summary, filesChanged: Array.from(ctx.ledger.keys()), messages: loop.exportThread(), projectFiles, checklist, evidence: ctx.goalEvidence?.text(), unsettled, printed: ctx.goalEvidence && ((line: string) => ctx.goalEvidence!.printed(line)), proves: ctx.goalEvidence && ((line: string) => ctx.goalEvidence!.proves(line)), filesOnDisk: ctx.goalEvidence?.filesOnDisk() }, signal);
      // An agent that says itself it has not finished needs no judge: it goes on with what it named. The first check still runs, since
      // it takes the condition apart into the checklist.
      verdict = checks?.problem
        ? { met: false, reason: `Codoptic ran the mission's checks, and not all of them pass.\n${checks.problem}` }
        : result.stopReason === 'completed' && !result.success && result.summary.trim() && checklist
        ? { met: false, reason: unfinished(loop, result.summary) }
        : await throughOutages(check, check, () => null, ctx, { signal, waitUnitMs: input.waitUnitMs, tellLong, outage: outageClock });
      for (const minutes of UNUSABLE_WAITS_MIN) {
        if (verdict || signal?.aborted) break;
        const waitMs = minutes * (input.waitUnitMs ?? 60_000);
        await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:goal`, title: `The goal could not be checked yet. Trying again in ${minutes} min.`, phase: 'goal_check', status: 'warning', createdAt: Date.now() } });
        await abortableSleep(waitMs, signal ?? new AbortController().signal).catch(() => undefined);
        if (!signal?.aborted) verdict = await throughOutages(check, check, () => null, ctx, { signal, waitUnitMs: input.waitUnitMs, tellLong, outage: outageClock });
      }
    } catch (error) {
      if (signal?.aborted) return { ...result, stopReason: 'aborted' };
      throw error;
    }
    if (signal?.aborted) return { ...result, stopReason: 'aborted' };
    if (!verdict) {
      // The work goes on: showing the proof afresh also gives the next check something shorter to read.
      verdict = { met: false, reason: 'The check gave no usable answer, so nothing is confirmed yet. Run what proves each part of the condition again, one command for each, and fix what fails.' };
    }
    let checked = verdict;
    // Judged as one piece, because no model took the condition apart: that is weaker, so it is taken apart now and judged by its
    // parts before "met" counts. When no model can, the goal says so instead of passing as one that was checked part by part.
    if (checked.met && !checklist && !checked.checklist && !input.judge) {
      const parts = await goalChecklist(input.session, { condition: goal.condition, request: input.prompt }, signal).catch(() => null);
      if (signal?.aborted) return { ...result, stopReason: 'aborted' };
      if (parts && parts.length > 1) {
        checklist = parts;
        checked = { met: false, reason: `The condition was judged only as a whole. It has these parts, and each has to be shown:\n${parts.map((part) => `- ${part}`).join('\n')}` };
      } else if (!parts) checked = { ...checked, reason: `${checked.reason}\nNo list of its parts could be made, so it was checked as a whole.` };
    }
    let sendBack: string | undefined;
    let gaveUp = false;
    // The judge reads what the agent showed it, tests the agent wrote included. Before "met" counts, someone who saw neither checks
    // the result against the request.
    // An agent that says it is done is told both at once: what the judge misses, and what is wrong when its code is called. Kept for
    // after "met", the second came 75 minutes into a run that had gone wrong in its first ten.
    let needsLook: string | undefined;
    // Asked not to run anything, the independent check is left out too, and the goal's ending says so.
    const noRun = noChecksAsked(ctx.personSaid);
    if (noRun && checked.met) checked = { ...checked, reason: `${checked.reason}\nNothing was run to check it, as you asked.` };
    if (!noRun && (checked.met || (result.success && !checks?.problem && ctx.agreedPoints?.length))) {
      const runCheck = (fresh: boolean) => (input.independent ?? independentRound)(ctx, { session: input.session, prompt: input.prompt, condition: goal.condition, answer: result.summary, signal, fresh });
      const agreed = ctx.agreedPoints?.length ?? 0;
      let second = await runCheck(false);
      if (signal?.aborted) return { ...result, stopReason: 'aborted' };
      let outcome = checkVerdict(second, agreed, ctx.autonomy);
      // A check that did not settle is run once more on the same code. Two that did not settle end the goal for a person to look at:
      // a check that cannot run must not loop the goal for ever.
      for (let attempt = 1; outcome.kind === 'unsettled' && attempt < CHECK_ATTEMPTS && !signal?.aborted; attempt += 1) {
        second = await runCheck(true);
        if (signal?.aborted) return { ...result, stopReason: 'aborted' };
        outcome = checkVerdict(second, agreed, ctx.autonomy);
      }
      // No list was agreed at the start (the model could not be reached then), so the first one made is kept: a list made anew at
      // each check, or after a restart, holds the same work to something else every time.
      // A round that found functions missing listed nothing to call.
      const made = second?.result.lacking ? undefined : second?.result.points;
      if (!agreed && made?.length) {
        ctx.agreedPoints = made;
        await updateGoal(goal.sessionId, (current) => { if (current.runId === ctx.runId) current.points ??= made; });
      }
      if (outcome.kind === 'unsettled') {
        // A 429 is not a failed check. The live mission stopped for a person after two of them, though the same check can run later.
        // Read from the check's own note only. The reason also quotes the points left open, and a request about rate limits
        // ("answer 429 after five tries") read as a full provider, so the goal would have asked again for ever.
        const why = () => (outcome.kind === 'unsettled' && second?.result.status === 'unavailable' ? second.result.note ?? '' : '');
        let waited = 0;
        let told = false;
        for (let rest = 0; transientCheck(why()) && !signal?.aborted; rest += 1) {
          const full = rateLimited(why());
          if (!full && rest >= OUTAGE_WAITS_MIN.length) break;
          const minutes = waited >= LONG_OUTAGE_MIN ? LONG_OUTAGE_WAIT_MIN : OUTAGE_WAITS_MIN[Math.min(rest, OUTAGE_WAITS_MIN.length - 1)]!;
          if (waited >= LONG_OUTAGE_MIN && !told) {
            told = true;
            await tellLong?.(`The work is done, but the independent check has been refused for ${Math.round(waited / 60)} hours because the model provider is full. It goes on trying by itself.`).catch(() => undefined);
          }
          waited += minutes;
          // Kept on the goal, so a page opened later says why it is quiet and that nothing is asked of the person.
          const waiting = await updateGoal(goal.sessionId, (current) => {
            if (current.runId !== ctx.runId) return;
            current.note = `Waiting for the independent check: ${full ? 'the model provider is full' : 'it ran out of time'}. It tries again by itself in ${minutes} min.`;
            // Kept with the note, so a restart during the wait finishes it (goalResume.ts).
            current.wait = { from: Date.now(), until: Date.now() + minutes * (input.waitUnitMs ?? 60_000) };
          });
          if (waiting && waiting.runId === ctx.runId) await ctx.emitRuntime('goal.updated', goalView(waiting));
          await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:goal`, title: `The independent check was refused. Trying again in ${minutes} min.`, phase: 'goal_check', status: 'warning', createdAt: Date.now() } });
          await abortableSleep(minutes * (input.waitUnitMs ?? 60_000), signal ?? new AbortController().signal).catch(() => undefined);
          await clearWait(goal.sessionId, ctx.runId);
          if (signal?.aborted) return { ...result, stopReason: 'aborted' };
          second = await runCheck(true);
          if (signal?.aborted) return { ...result, stopReason: 'aborted' };
          outcome = checkVerdict(second, agreed, ctx.autonomy);
        }
      }
      if (outcome.kind === 'faults' && second) {
        const { faults, lacking } = second.result;
        const worn = lacking ? [] : faults.filter((fault) => (complaints[fault.point.id] ?? 0) >= turnsOf(fault));
        const live = faults.filter((fault) => !worn.includes(fault));
        // Only what is still complained about keeps its count: a point that held in between is a new complaint.
        complaints = Object.fromEntries(faults.map((fault) => [fault.point.id, Math.min((complaints[fault.point.id] ?? 0) + 1, turnsOf(fault))]));
        const disputed = worn.length ? `Still said to be wrong after the agent looked at ${worn.length === 1 ? 'it' : 'them'} again, so either the check is mistaken or the agent cannot fix it: ${worn.map((fault) => `${fault.point.requirement} (${fault.why})`).join('; ')}` : '';
        if (live.length || lacking) {
          sendBack = `${checked.met ? '' : `The goal is not met yet. A separate check of what your tools returned found: ${checked.reason}\n\n`}${faultsForAgent({ ...second.result, faults: live })}`;
          gaveUp = second.rounds > GOAL_ROUNDS;
          checked = { ...checked, met: false, reason: `${checked.met ? '' : `${checked.reason}\n`}${independentSummary(second.result)}. ${[...live, ...worn].map((fault) => fault.why).join(' ')}`.slice(0, 3_000) };
        } else if (checked.met) {
          // Nothing else is left: the person decides, and a later message starts the count again.
          needsLook = disputed.slice(0, 1_500);
          complaints = {};
          checked = { ...checked, met: false, reason: `${independentSummary(second.result)}. ${disputed}`.slice(0, 3_000) };
        } else {
          // The agent works on what the judge misses, and hears no more of these.
          sendBack = `The goal is not met yet, so the run goes on. The condition: ${goal.condition}\n\nA separate check of what your tools returned found: ${checked.reason}\n\nDo what is missing, run what proves it, then call attempt_completion again.`;
          checked = { ...checked, reason: `${checked.reason}\n${disputed}`.slice(0, 3_000) };
        }
      } else if (outcome.kind === 'unsettled') {
        needsLook = `The independent check could not settle, twice: ${outcome.reason}`.slice(0, 1_000);
        checked = { ...checked, met: false, reason: `${checked.reason}\n${needsLook}` };
      } else if (outcome.kind === 'held' && outcome.open && checked.met) {
        // A point nobody settled is not met. It joins the judge's checklist, so the agent has to show it, and the judge settles it
        // from that. One already on the list was just judged as shown.
        const list = checklist ?? checked.checklist ?? [goal.condition];
        // Only a point the request asks for can send the agent back: the check writes some of its own.
        const unlisted = outcome.open.filter((point) => !list.includes(point) && !notAsked.has(point));
        const unshown = unlisted.length ? await askedPoints(input.session, { condition: goal.condition, request: input.prompt, points: unlisted.map((point) => openPoint(point, second!.result, input.prompt)) }, signal) : [];
        if (signal?.aborted) return { ...result, stopReason: 'aborted' };
        for (const point of unlisted) if (!unshown.includes(point)) notAsked.add(point);
        // Asked to show a point, the agent has to run something: the judge's word on the same output settles nothing.
        const asked = unsettledNow?.points.filter((point) => outcome.open!.includes(point)) ?? [];
        const idleOnThem = asked.length && ctx.goalEvidence && !ctx.goalEvidence.ranSince(unsettledNow!.after);
        if (unshown.length) {
          checklist = [...list, ...unshown];
          const named = unshown.map((point) => `- ${point}`).join('\n');
          unsettledNow = { points: [...asked, ...unshown], after: ctx.goalEvidence?.mark() ?? 0, asked: 0 };
          checked = { ...checked, met: false, reason: `The rest is shown, but these points could not be settled by the independent check:\n${named}`.slice(0, 3_000) };
          sendBack = `The goal is not met yet. The independent check of your result could not settle these points:\n${named}\n\nFor each one, run a command whose output shows that it holds, and fix it if it does not. A separate check wrote these points: change nothing the request itself does not ask for. Then call attempt_completion again.`;
        } else if (idleOnThem) {
          const named = asked.map((point) => `- ${point}`).join('\n');
          checked = { ...checked, met: false, reason: `Nothing has been run since these points were named, so they are not shown:\n${named}`.slice(0, 3_000) };
          // Twice without a run is a point no command can show, or an agent that will not: the person decides.
          if (unsettledNow!.asked >= 1) needsLook = `these points could not be shown by running anything: ${asked.join('; ')}`.slice(0, 1_000);
          else sendBack = `The goal is not met yet. Nothing was run to show these points:\n${named}\n\nFor each one, run a command or check whose output shows that it holds. If none can show it, say so and why.`;
          unsettledNow = { ...unsettledNow!, asked: needsLook ? 0 : unsettledNow!.asked + 1 };
        } else {
          const ran = outcome.open.filter((point) => !notAsked.has(point));
          const extra = outcome.open.filter((point) => notAsked.has(point));
          checked = { ...checked, reason: [checked.reason, ran.length ? `The independent check could not settle these points; what the agent ran shows them: ${ran.join('; ')}.` : '', extra.length ? `It could not settle these either, which the request does not ask for, so nothing was changed for them: ${extra.join('; ')}.` : ''].filter(Boolean).join('\n').slice(0, 3_000) };
        }
      } else if (outcome.kind === 'not_checkable' && checked.met) {
        // Said plainly, so a goal met without a check does not read as one that was checked.
        checked = { ...checked, reason: `${checked.reason}\nNothing here can run the independent check: ${outcome.reason}.`.slice(0, 3_000) };
      }
    }
    if (checked.checklist && !checklist) checklist = checked.checklist;
    // Things the agent itself found and left open still stand between a met goal and its end. No further look is forced (Q3.6).
    const open = checked.met ? await ctx.mission?.before() : null;
    if (open) {
      checked = { ...checked, met: false, unmet: [], reason: 'Every agreed point is shown, but things found on the way are still open.' };
      sendBack = open;
    }
    // A finish the evidence does not back is sent back once, with what it says. If it is still doubtful, the goal waits for a look.
    const doubt = checked.met && !open
      ? await doubtfulFinish({ reason: checked.reason, shows: checks?.shows ?? [], failed: checks?.failed ?? [], askedForTests: checks?.askedForTests ?? false, quote: checks?.askedQuote ?? null, askFails: (sentence) => reasonSaysStillFails(input.session, { sentence, request: askedText }, signal) })
      : null;
    if (doubt) {
      checked = { ...checked, met: false, unmet: [], reason: doubt.reason };
      if (doubts < 1) {
        doubts += 1;
        sendBack = doubt.sendBack;
      } else {
        needsLook = doubt.reason;
      }
    }
    // Failures from before this goal are excused, and named to the person, when the person did not ask for them to pass.
    const excused = checks?.excused.length ? `Not counted, because it failed before this goal began: ${checks.excused.map((command) => `\`${command}\``).join(', ')}.` : undefined;
    if (checked.met && excused) checked = { ...checked, reason: `${checked.reason}\n${excused}` };
    const now = progressMark(ctx, loop);
    // The same failing reason with the same checks failing, again and again, is no progress, even when files changed (Q3.7).
    const sig = checked.met ? '' : failureSignature(checks?.failed ?? [], checked.reason);
    const repeated = sig !== '' && sig === lastSig;
    lastSig = sig;
    idle = now === mark || repeated ? idle + 1 : 0;
    if (!idle && !gaveUp) rests = 0;
    mark = now;
    const stuck = !checked.met && (gaveUp || idle >= MAX_IDLE_CHECKS - 1);
    giveUps = result.stopReason === 'completed' && !result.success ? giveUps + 1 : 0;
    const afresh = stuck || giveUps >= MAX_GIVE_UPS;
    const restMin = STALL_RESTS_MIN[Math.min(rests, STALL_RESTS_MIN.length - 1)]!;
    // An ordinary request slept for 15 minutes, twice, over one point of the independent check (2 January 2027).
    if (stuck && restMin && input.byLength) needsLook ??= `it is not getting further, also not another way. Still missing: ${checked.reason}`.slice(0, 1_000);
    const resting = stuck && restMin > 0 && !needsLook;
    const record = await updateGoal(goal.sessionId, (current) => {
      if (current.runId !== ctx.runId) return;
      current.checks.push({ at: Date.now(), met: checked.met, reason: checked.reason });
      current.checkCount += 1;
      if (checklist) current.checklist = checklist;
      if (unsettledNow) current.unsettled = unsettledNow;
      if (checked.met) current.status = 'met';
      current.stall = stuck ? { mark, idle: 0, rests: rests + 1, giveUps, sig } : { mark, idle, rests, giveUps, sig };
      current.doubts = doubts || undefined;
      current.complaints = Object.keys(complaints).length ? complaints : undefined;
      current.note = stuck && !needsLook ? (resting ? `It is not getting further, so it rests ${restMin} minutes and then tries another way.` : 'It is not getting further, so it tries another way.') : checked.met && excused ? excused : undefined;
      current.wait = resting ? { from: Date.now(), until: Date.now() + restMin * (input.waitUnitMs ?? 60_000) } : undefined;
    });
    await ctx.mission?.round({ met: checked.met, unmet: checked.unmet, reason: checked.reason });
    const shown = ctx.mission ? await loadGoal(goal.sessionId) : record;
    if (shown && shown.runId === ctx.runId) await ctx.emitRuntime('goal.updated', goalView(shown));
    if (checked.met) return result;
    if (needsLook) {
      // A comparison has nobody to answer: a question would wait in its copy for ever. It ends as not settled, and the verdict says so.
      if (holdingWrites()) {
        await settle(goal.sessionId, 'failed', `Not settled in the comparison: ${needsLook}.`, ctx.emitRuntime, ctx.runId);
        return result;
      }
      await settle(goal.sessionId, 'waiting', `Needs a look: ${needsLook}. Send a message to go on.`, ctx.emitRuntime, ctx.runId);
      return result;
    }
    if (stuck) {
      // The person is told once, when another way did not help either.
      if (rests === 1) await input.tellStuck?.(ctx.runId, `The goal is not met, and the agent is not getting further. It goes on trying. Still missing: ${checked.reason}`.slice(0, 1_000)).catch(() => undefined);
      rests += 1;
      idle = 0;
      await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:goal`, title: restMin ? `Not getting further. Trying another way in ${restMin} min.` : 'Not getting further. Trying another way.', phase: 'goal_check', status: 'warning', createdAt: Date.now() } });
      await abortableSleep(restMin * (input.waitUnitMs ?? 60_000), signal ?? new AbortController().signal).catch(() => undefined);
      await clearWait(goal.sessionId, ctx.runId);
      if (signal?.aborted) return { ...result, stopReason: 'aborted' };
      // Its rounds were spent on one approach; the next one is checked afresh.
      if (ctx.independent) ctx.independent.rounds = 0;
    }
    // A new round waits while Pause all is on; a stop still ends it.
    await waitWhilePaused(signal).catch(() => undefined);
    options.budget = input.newBudget();
    if (afresh) {
      loop.startAfresh();
      giveUps = 0;
    }
    result = await work(() => loop.continueWith(
      `${afresh ? AFRESH : ''}${news ? `${news}\n\n` : ''}${sendBack ?? `The goal is not met yet, so the run goes on. The condition: ${goal.condition}\n\nA separate check of what your tools returned found: ${checked.reason}\n\nDo what is missing, run what proves it, then call attempt_completion again. If something only the person can decide or provide is in the way, ask with ask_clarifying_questions.`}`,
      ctx,
      options,
    ));
  }
}

/**
 * What a goal that ended unmet says about its checks, in words for the person: never checked, or what failed and what the last check
 * found. Without it a goal that ran no check read the same as one that was checked (W1, "never checked").
 */
export function checkWords(goal: GoalRecord): string {
  if (neverChecked(goal)) return ' Never checked, so nothing is shown to pass.';
  const failing = (goal.mission?.checks ?? []).filter((check) => check.last?.result === 'failed').map((check) => check.command);
  const last = goal.checks.at(-1);
  const parts = [
    failing.length ? `Failing at the last check: ${failing.join(', ')}.` : '',
    last && !last.met ? `The last check found: ${last.reason.replace(/\s+/g, ' ').trim().slice(0, 200)}` : '',
  ].filter(Boolean);
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/** The goal's last word when a run ends. One the driver already settled is left alone. */
export async function closeGoalRun(sessionId: string, runId: string, signal: AbortSignal | undefined, emitRuntime: EmitRuntime, failure?: string): Promise<void> {
  const goal = await updateGoal(sessionId, (record) => {
    if (record.runId !== runId) return;
    closeRunTime(record);
    if (record.status !== 'active') return;
    if (signal?.aborted && signal.reason?.name === 'TimeoutError') {
      record.status = 'out_of_time';
      record.note = `The time you allowed is used up. What was done is kept; set the goal again to go on.${checkWords(record)}`;
    } else if (signal?.aborted) {
      record.status = 'stopped';
      record.note = `You stopped the run.${checkWords(record)}`;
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
