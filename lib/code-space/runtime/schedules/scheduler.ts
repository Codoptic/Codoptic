import type { RunIndexRecord } from '@/lib/code-space/runtime/runIndex';
import { randomBytes } from 'node:crypto';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntimeRequestSchema, type AgentRuntimeRequest } from '@/lib/code-space/runtime/run/schemas';
import { clampAutonomy } from '@/lib/code-space/runtime/autonomyCeiling';
import { processAlive } from '@/lib/code-space/runtime/fileLock';
import { isPaused, readPauseState } from '@/lib/code-space/runtime/pauseSwitch';
import { redactSecretText } from '@/lib/security/secrets';
import { type ScheduleRecord, findSchedule, listAllSchedules, mutateSchedule } from './store';
import { projectFingerprint } from './fingerprint';
import { nextOccurrence } from './timing';
import { afterLong } from '../longTimer';

/**
 * Runs schedules while this server is up. One timer sleeps until the next due time (no polling), and each due occurrence
 * is claimed under the project's file lock, so two servers on one Mac cannot both start it. A run that was due while the
 * server was off starts once at boot when the person ticked "catch up" and it was due within 24 hours; otherwise it is
 * marked missed. A schedule whose last run is still going is skipped, never run twice at once.
 */

/** A due time this late or later is treated as missed (the Mac was asleep, or the server was down), unless catch-up applies. */
export const ON_TIME_MS = 2 * 60_000;
export const CATCH_UP_MS = 24 * 60 * 60_000;
/** The longest one sleep may be. Also picks up schedules another process changed. */
const MAX_SLEEP_MS = 24 * 60 * 60_000;
const MESSAGE_CHARS = 2_000;
/**
 * When no model could be reached and the run used no tool, it is tried again after these waits: three tries, each longer
 * than the last. Nothing was done, so a try cannot repeat a side effect.
 */
export const UNREACHABLE_RETRY_WAITS_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000];
/** This many occurrences in a row that failed raise one alert, and a note on the schedule. Later failures stay quiet until one succeeds. */
export const FAILURE_ALERT_STREAK = 3;

/**
 * How a scheduled run ended. `stopped`: a person stopped it, which is neither a finish nor a failure. `unreachable`: no model
 * could be reached at all. `toolsRan`: the run used at least one tool, so it must not be repeated on its own.
 */
export interface ScheduledRunEnd {
  error?: string;
  stopped?: boolean;
  unreachable?: boolean;
  toolsRan?: boolean;
}

/** What the scheduler tells the person when a schedule keeps failing. */
export interface FailingSchedule {
  projectName: string;
  name: string;
  streak: number;
}

export interface SchedulerDeps {
  now: () => number;
  fingerprint: (projectRoot: string) => Promise<string>;
  /** Starts one run as a person would, and reports its run id when the run is created. Resolves when the run ends. */
  startRun: (record: ScheduleRecord, onRunCreated: (runId: string) => void) => Promise<ScheduledRunEnd>;
  /** Tells the person a schedule keeps failing. Called once per run of failures. */
  alertFailing?: (failing: FailingSchedule) => Promise<void>;
}

async function alertFailingSchedule(failing: FailingSchedule): Promise<void> {
  const { alertScheduleFailing } = await import('@/lib/alerts/service');
  return alertScheduleFailing(failing);
}

export const defaultDeps: SchedulerDeps = {
  now: () => Date.now(),
  fingerprint: projectFingerprint,
  startRun: startScheduledRun,
};

interface SchedulerState {
  started: boolean;
  /** Cancels the armed timer. */
  timer?: () => void;
  generation: number;
  inFlight: Set<Promise<unknown>>;
}

// One scheduler per server process: kept on globalThis so the instrumentation hook and the API routes share it.
const live = globalThis as typeof globalThis & { __codopticScheduler?: SchedulerState };
const state: SchedulerState = (live.__codopticScheduler ??= { started: false, generation: 0, inFlight: new Set() });

/** A claim token: the process that claimed a run and a random part, so a finished run only clears its own claim. */
function newOwner(): string {
  return `${process.pid}:${randomBytes(6).toString('hex')}`;
}

/** True while the process that claimed a run still exists. A claim from a process that died is taken over. */
function claimAlive(owner: string): boolean {
  return processAlive(Number.parseInt(owner.split(':')[0] ?? '', 10));
}

/** Moves a record to its next due time, or switches a one-off off. */
function advance(record: ScheduleRecord, now: number): void {
  if (record.timing.kind === 'once') {
    record.nextRunAt = null;
    record.enabled = false;
    return;
  }
  record.nextRunAt = nextOccurrence(record.timing, now, record.anchorAt);
}

function clip(message: string): string {
  return redactSecretText(message).slice(0, MESSAGE_CHARS);
}

/** Starts the due occurrence of a schedule, or records why it did not start. */
async function fireDue(due: ScheduleRecord, deps: SchedulerDeps): Promise<void> {
  const { projectRoot: root, id } = due;
  const occurrence = due.nextRunAt;
  if (occurrence === null) return;
  const now = deps.now();
  // A time that passed while Pause all was on is not late: it starts once the switch is off, as if it had been due then.
  const pause = readPauseState();
  const late = now - (pause.paused ? occurrence : Math.max(occurrence, pause.changedAt));
  const catchingUp = due.catchUp && late <= CATCH_UP_MS;
  // A retry is a try the person was already told about: a late one still runs rather than being marked missed.
  const retrying = (due.retryAttempt ?? 0) > 0;

  if (late > ON_TIME_MS && !catchingUp && !retrying) {
    await mutateSchedule(root, id, (record) => {
      if (record.nextRunAt !== occurrence) return false;
      record.lastResult = 'missed';
      record.lastRunAt = now;
      record.lastMessage = `Codoptic was not running at ${new Date(occurrence).toLocaleString('en-AU')}, so this run did not start.`;
      advance(record, now);
    });
    return;
  }

  // Checked before the claim: reading the project is slow and must not hold the lock.
  let fingerprint: string | undefined;
  if (due.onlyWhenChanged) {
    fingerprint = await deps.fingerprint(root);
    if (fingerprint === due.lastFingerprint) {
      await mutateSchedule(root, id, (record) => {
        if (record.nextRunAt !== occurrence) return false;
        record.lastResult = 'unchanged';
        record.lastRunAt = now;
        record.lastMessage = 'Nothing in the project changed since the last run, so this run did not start.';
        advance(record, now);
      });
      return;
    }
  }

  const owner = newOwner();
  // Set inside the locked change below, which TypeScript cannot see when it narrows this variable.
  const claimState = { outcome: 'none' as 'start' | 'skipped' | 'none' };
  const claimed = await mutateSchedule(root, id, (record) => {
    // Another process already took this occurrence: it moved on, so there is nothing to do here.
    if (record.nextRunAt !== occurrence) return false;
    advance(record, now);
    if (record.activeOwner && claimAlive(record.activeOwner)) {
      claimState.outcome = 'skipped';
      record.lastResult = 'skipped';
      record.lastRunAt = now;
      record.lastMessage = 'The last run was still going, so this time was skipped.';
      return;
    }
    claimState.outcome = 'start';
    claim(record, owner, now, fingerprint);
  });
  if (claimed && claimState.outcome === 'start') launch(claimed, owner, deps);
}

function claim(record: ScheduleRecord, owner: string, now: number, fingerprint?: string): void {
  record.activeOwner = owner;
  record.activeSince = now;
  record.activeRunId = undefined;
  record.lastResult = 'running';
  record.lastRunAt = now;
  record.lastRunId = undefined;
  record.lastMessage = undefined;
  if (fingerprint !== undefined) record.lastFingerprint = fingerprint;
}

/** Runs one claimed occurrence in the background and records how it ended. Only the claim's own owner clears it. */
function launch(record: ScheduleRecord, owner: string, deps: SchedulerDeps): void {
  const { projectRoot: root, id } = record;
  let created: Promise<unknown> = Promise.resolve();
  const work = (async () => {
    let result: ScheduledRunEnd;
    try {
      result = await deps.startRun(record, (runId) => {
        created = created.then(() =>
          mutateSchedule(root, id, (current) => {
            if (current.activeOwner !== owner) return false;
            current.activeRunId = runId;
            current.lastRunId = runId;
          }),
        );
      });
    } catch (error) {
      result = { error: error instanceof Error ? error.message : 'The run could not be started.' };
    }
    await created.catch(() => undefined);
    // Set inside the locked change below, which TypeScript cannot see when it narrows a plain variable.
    const alerting: { failing: FailingSchedule | null } = { failing: null };
    await mutateSchedule(root, id, (current) => {
      if (current.activeOwner !== owner) return false;
      delete current.activeOwner;
      delete current.activeRunId;
      delete current.activeSince;
      const attempt = current.retryAttempt ?? 0;
      // No model reached and no tool ran: nothing was done, so the occurrence is tried again after a growing wait.
      if (result.error && !result.stopped && result.unreachable && !result.toolsRan && attempt < UNREACHABLE_RETRY_WAITS_MS.length) {
        const retryAt = deps.now() + UNREACHABLE_RETRY_WAITS_MS[attempt]!;
        current.retryAttempt = attempt + 1;
        // A one-off was switched off when it was claimed; a retry needs it on again.
        current.enabled = true;
        current.nextRunAt = retryAt;
        current.lastResult = 'failed';
        current.lastMessage = clip(`${result.error} No model could be reached, so this run will try again at ${new Date(retryAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })} (try ${attempt + 1} of ${UNREACHABLE_RETRY_WAITS_MS.length}).`);
        return;
      }
      current.retryAttempt = 0;
      current.lastResult = result.stopped ? 'stopped' : result.error ? 'failed' : 'finished';
      if (result.stopped || !result.error) {
        current.failureStreak = 0;
        current.lastMessage = undefined;
        return;
      }
      current.failureStreak = (current.failureStreak ?? 0) + 1;
      const streak = current.failureStreak;
      current.lastMessage = clip(streak >= FAILURE_ALERT_STREAK ? `${result.error} This schedule has failed ${streak} runs in a row.` : result.error);
      if (streak === FAILURE_ALERT_STREAK) alerting.failing = { projectName: current.projectName, name: current.name, streak };
    });
    if (alerting.failing) await (deps.alertFailing ?? alertFailingSchedule)(alerting.failing).catch((error: unknown) => console.error('[schedule] alert not sent', error instanceof Error ? error.message : error));
  })()
    .catch((error: unknown) => console.error('[schedule] run bookkeeping failed', error instanceof Error ? error.message : error))
    .finally(() => state.inFlight.delete(work));
  state.inFlight.add(work);
}

/** Starts every schedule that is due now. Each one is claimed separately, so one bad schedule does not stop the rest. */
export async function tick(deps: SchedulerDeps = defaultDeps): Promise<void> {
  // Pause all: no schedule fires while it is on. Turning it off calls refreshScheduler, which catches up.
  if (isPaused()) return;
  const now = deps.now();
  const due = (await listAllSchedules()).filter((record) => record.enabled && record.nextRunAt !== null && record.nextRunAt <= now);
  for (const record of due) {
    await fireDue(record, deps).catch((error: unknown) => console.error('[schedule] could not run', error instanceof Error ? error.message : error));
  }
}

/** Sleeps one timer until the earliest enabled due time. Calling it again replaces the timer, so only one is ever armed. */
export async function armTimer(deps: SchedulerDeps = defaultDeps): Promise<void> {
  const generation = ++state.generation;
  state.timer?.();
  state.timer = undefined;
  const next = (await listAllSchedules())
    .filter((record) => record.enabled && record.nextRunAt !== null)
    .reduce<number | null>((earliest, record) => (earliest === null || (record.nextRunAt as number) < earliest ? (record.nextRunAt as number) : earliest), null);
  if (generation !== state.generation || next === null || isPaused()) return;
  const delay = Math.min(Math.max(next - deps.now(), 0), MAX_SLEEP_MS);
  // The wall clock is watched, so a schedule due while the Mac slept runs soon after it wakes.
  state.timer = afterLong(delay, () => {
    state.timer = undefined;
    tick(deps)
      .catch((error: unknown) => console.error('[schedule] tick failed', error instanceof Error ? error.message : error))
      .finally(() => void armTimer(deps));
  }, deps.now);
}

/** Called once when the server starts: catches up on what was due while it was off, then sleeps until the next due time. */
export async function startScheduler(deps: SchedulerDeps = defaultDeps): Promise<void> {
  if (state.started) return;
  state.started = true;
  await tick(deps);
  await armTimer(deps);
}

/** Called after a schedule is made, changed or removed, so the timer follows the new due times. */
export async function refreshScheduler(deps: SchedulerDeps = defaultDeps): Promise<void> {
  await armTimer(deps);
}

/** Starts a schedule now, whatever its timing. Refused while its last run is still going, or while Pause all is on. */
export async function runScheduleNow(id: string, deps: SchedulerDeps = defaultDeps): Promise<{ ok: true } | { ok: false; status: 404 | 409; error: string }> {
  if (isPaused()) return { ok: false, status: 409, error: 'Pause all is on, so no schedule starts. Turn it off to run this schedule.' };
  const found = await findSchedule(id);
  if (!found) return { ok: false, status: 404, error: 'That schedule does not exist. It may have been deleted.' };
  const fingerprint = found.onlyWhenChanged ? await deps.fingerprint(found.projectRoot) : undefined;
  const owner = newOwner();
  let busy = false;
  const claimed = await mutateSchedule(found.projectRoot, id, (record) => {
    if (record.activeOwner && claimAlive(record.activeOwner)) {
      busy = true;
      return false;
    }
    claim(record, owner, deps.now(), fingerprint);
  });
  if (!claimed) return { ok: false, status: 404, error: 'That schedule does not exist. It may have been deleted.' };
  if (busy) return { ok: false, status: 409, error: 'This schedule is already running. Wait for it to finish, or stop it on the Runs page.' };
  launch(claimed, owner, deps);
  return { ok: true };
}

/** Resolves once every run started by this process has ended its bookkeeping. Used by tests and shutdown. */
export async function waitForRuns(): Promise<void> {
  while (state.inFlight.size > 0) await Promise.all([...state.inFlight]);
}

/**
 * Starts a scheduled run the same way a person's run starts on the server: no browser, no API key in the request (the
 * server's own key settings supply it), and the same autonomy ceiling. Resolves when the run ends.
 */
export async function startScheduledRun(record: ScheduleRecord, onRunCreated: (runId: string) => void): Promise<ScheduledRunEnd> {
  const [{ AgentRuntime }, { trackRun, untrackRun }, { readRunRecord }] = await Promise.all([
    import('@/lib/code-space/runtime/agentRuntime'),
    import('@/lib/code-space/runtime/runClients'),
    import('@/lib/code-space/runtime/runIndex'),
  ]);
  const previous = record.lastRunId ? await readRunRecord(record.lastRunId, () => false).catch(() => null) : null;
  const request = scheduledRunRequest(record, Date.now(), previous);
  let runId: string | undefined;
  let error: string | undefined;
  let unreachable = false;
  let toolsRan = false;
  const emit = (event: AgentSSEEvent) => {
    if (!runId && event.type === 'structured_event' && event.event.type === 'run.created' && event.event.runId) {
      runId = event.event.runId;
      trackRun(runId, { projectName: record.projectName, headless: false });
      onRunCreated(runId);
    } else if (event.type === 'structured_event' && event.event.type === 'tool.started') {
      toolsRan = true;
    } else if (event.type === 'agent_error') {
      error = event.message;
      unreachable = event.refusal === 'model_unreachable';
    }
  };
  try {
    await new AgentRuntime().run(request, emit);
  } catch (caught) {
    error = caught instanceof Error ? caught.message : 'The run stopped with an error.';
  } finally {
    if (runId) untrackRun(runId);
  }
  // The run's own record says whether a person stopped it; the events do not differ from a quiet finish.
  const ended = runId ? await readRunRecord(runId, () => false) : null;
  return {
    ...(error ? { error: clip(error) } : {}),
    ...(ended?.state === 'stopped' ? { stopped: true } : {}),
    ...(unreachable ? { unreachable: true } : {}),
    ...(toolsRan ? { toolsRan: true } : {}),
  };
}

/**
 * The request a scheduled run starts with. It is marked `unattended` (nobody is watching), so an approval nobody answers is
 * declined after the approval time and a provider's stated wait is kept in full.
 */
export function scheduledRunRequest(record: ScheduleRecord, now = Date.now(), previous: Pick<RunIndexRecord, 'state' | 'answer' | 'startedAt'> | null = null): AgentRuntimeRequest {
  // Each time is a new conversation; without the last report a daily check finds the same things every day.
  const last = previous?.answer ? `\n\nThe last time this ran (${new Date(previous.startedAt).toLocaleString('en-AU')}, ${previous.state}) it reported:\n<last_report>\n${previous.answer}\n</last_report>\nDo not repeat what is settled: say what is new.` : '';
  return AgentRuntimeRequestSchema.parse({
    sessionId: `schedule-${record.id}-${now}`,
    projectRoot: record.projectRoot,
    projectName: record.projectName,
    messages: [{ role: 'user', content: `${record.prompt}${last}` }],
    model: record.model,
    providerId: record.providerId,
    apiKey: '',
    mode: record.mode,
    autonomy: clampAutonomy(record.autonomy).value,
    goal: record.goal,
    unattended: true,
  });
}
