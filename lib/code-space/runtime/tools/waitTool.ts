import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ToolCall } from '@/lib/agent/providers';
import { processShared } from '@/lib/processShared';
import { adoptJob, backgroundJobsOfRun, getBackgroundJob, stopJobsOf, waitForJob } from '../backgroundJobs';
import { isInsideReal } from '../realPath';
import { hasEnded, readRunRecord } from '../runIndex';
import { getRunAbortSignal } from '../runAbortRegistry';
import { onMessageArrival } from '../steerQueue';
import { safeTest } from '../safeRegex';
import { cancelWake, duration, wakeFromPullRequest } from '../wakes/dispatcher';
import { isChecksRef, isNamedAddress, projectTexts, readChecks } from '../wakes/ciWatch';
import { PermissionManager } from '../permissionManager';
import type { RuntimeToolDefinition } from '../toolRegistry';
import { monitorsOf, startMonitor, stopMonitor, tellPersonLost, type MonitorDeps } from '../wakes/monitors';
import { loadWake, saveWake, type Wake } from '../wakes/store';
import type { CodeAgentContext, ToolExecutionResult } from './context';
import { stampOf } from './fileStamp';
import { str } from './shared';

/** A wait this short is spent here: ending the run and starting it again takes longer. */
const IN_PLACE_MS = 4 * 60_000;
/** Waiting only for an event: the latest it wakes to look for itself. */
const EVENT_WAIT_MS = 24 * 60 * 60_000;
const LONGEST_WAIT_MS = 90 * 24 * 60 * 60_000;

/** Runs that are ending to wait, and for what. The runtime starts the watch once the run has let go. */
const asleep = processShared('waitTool.asleep', () => new Map<string, Wake>());
export const isFallingAsleep = (runId: string): boolean => asleep.has(runId);
export function takeAsleep(runId: string): Wake | undefined {
  const wake = asleep.get(runId);
  asleep.delete(runId);
  return wake;
}

const refuse = (content: string): ToolExecutionResult => ({ content, isError: true, recoverable: true });

/** An https address, or a plain-http one on this Mac. Nothing else is read. */
const isWebAddress = (value: string): boolean => /^https:\/\/[^\s/]+/i.test(value) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(value);

export async function waitFor(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const { minutes, pattern } = call.input;
  const [reason, at, jobId, file, forRunId] = ['reason', 'at', 'jobId', 'path', 'runId'].map((name) => str(call.input[name]).trim()) as [string, string, string, string, string];
  if (ctx.isSubagent && call.input.cancel === true) return refuse('A helper cannot call off the conversation wait. Tell the agent that started you.');
  const checksRef = str(call.input.checks).trim();
  const address = str(call.input.address).trim();
  const expectText = str(call.input.expect).trim();
  const watching = Boolean(checksRef || address);
  if (call.input.cancel === true) {
    const wake = await cancelWake(ctx.sessionId, ctx.runId);
    return { content: wake ? `Called off. This conversation no longer wakes for: ${wake.reason}` : 'Nothing was going to wake this conversation.' };
  }
  if (!reason) return refuse('Say in reason what you are waiting for and what you will do then: you read it when you wake.');
  if (watching && ctx.isSubagent) return refuse('A helper cannot wait on checks or an address. Tell the agent that started you.');
  if (checksRef && !isChecksRef(checksRef)) return refuse(`"${checksRef}" is not a commit id, a pull request number or a pull request link.`);
  if (address) {
    if (!isWebAddress(address)) return refuse(`"${address}" is not an https address.`);
    if (!expectText) return refuse('Say in expect what the page must show before it counts as done, for example the version number.');
    // An address the person or the project named is read as it is. Any other is read only when a web page read would be allowed
    // in this run, so it never needs more approval than a page read does.
    // ctx.personSaid holds only the person's own messages (see toolExecutor personWrote); the project's own files are the other source.
    const named = isNamedAddress(address, [...(ctx.personSaid ?? []), ...(await projectTexts(ctx.root))]);
    if (!named && new PermissionManager().decide({ name: 'fetch_url', permission: 'auto', riskLevel: 'safe' } as RuntimeToolDefinition, ctx.autonomy).approvalRequired) {
      return refuse(`${address} is named neither by the person nor by the project, and reading an address the run has not been given is a web read: it needs the person's approval here. Ask them, and set the wait once they agree.`);
    }
  }
  // A wait that cannot be watched is refused now, and said plainly, rather than kept and left silent.
  let look: Awaited<ReturnType<typeof readChecks>> | undefined;
  if (checksRef) {
    look = await readChecks(ctx.root, checksRef);
    if (look.outcome === 'unavailable') return refuse(`${look.message ?? 'Codoptic cannot read the checks.'} Codoptic cannot watch the checks until it can, so the wait has not started.`);
    // A first look that already failed is the answer: there is nothing to wait for.
    if (look.outcome === 'failed') return { content: `The checks on ${checksRef} have failed, so no wait was set. Read what failed before you go on.\n${look.facts}` };
  }
  const now = Date.now();
  let ms: number | undefined;
  if (typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0) ms = minutes * 60_000;
  else if (at) {
    const time = new Date(at).getTime();
    if (!Number.isFinite(time)) return refuse(`"${at}" is not a date and time. Use this Mac's local time, for example 2026-12-27T09:00. It is now ${localTime(now)}.`);
    if (time <= now) return refuse(`${at} has passed. It is now ${localTime(now)}.`);
    ms = time - now;
  }
  if (ms === undefined && !jobId && !file && !forRunId && !watching) return refuse('Say what to wait for: minutes, at, jobId, path, runId, checks or address.');
  if (file && (path.isAbsolute(file) || !isInsideReal(ctx.root, path.join(ctx.root, file)))) return refuse('path has to be a file or folder in this project, from its root.');
  const job = jobId ? getBackgroundJob(jobId) : undefined;
  if (jobId && !job) return refuse(`No background job "${jobId}". job_list shows them.`);
  for (const id of forRunId.split(',').map((item) => item.trim()).filter(Boolean)) {
    if (id === ctx.runId) return refuse('That is this run. Name another one.');
    const run = await readRunRecord(id, (item) => getRunAbortSignal(item) !== undefined);
    if (!run) return refuse(`No run "${id}". list_runs shows them.`);
    // An asleep run goes on by itself, so it has not ended for whoever waits for it.
    if (hasEnded(run.state) && run.state !== 'asleep') return { content: `Run ${id} has already ended (${run.state}). Read it with read_run.` };
  }
  // A helper waiting on a file with no minutes waits here for up to 4 minutes, then reports.
  if (ctx.isSubagent && file && ms === undefined && !jobId) ms = IN_PLACE_MS;
  const longest = Math.min(ms ?? EVENT_WAIT_MS, LONGEST_WAIT_MS);
  // A helper may wait here. Sleeping would put the conversation that started it to sleep.
  if (ctx.isSubagent && longest > IN_PLACE_MS && !jobId) return refuse('A helper can wait in place for up to 4 minutes, a background job, or a file change. For a longer wait, tell the agent that started you.');
  const until = now + longest;
  const jobFrom = job ? (job.totalChars ?? job.output.length) : undefined;
  const stamp = file ? await stampOf(ctx.root, file) : undefined;

  if (job || (longest <= IN_PLACE_MS && !watching)) {
    const happened = await here({ ms: Math.min(longest, IN_PLACE_MS), jobId: job?.jobId, from: jobFrom, pattern: str(pattern), changed: file ? async () => (await stampOf(ctx.root, file)) !== stamp : undefined }, ctx);
    if (happened) return { content: happened === 'job' ? `Job ${jobId} ${job!.done ? 'has ended' : 'wrote what you wait for'}. Read it with job_output.` : happened === 'file' ? `${file} changed.` : 'A message from the person arrived. Read it before you go on.' };
    if (ctx.signal?.aborted) return refuse('Stopped.');
    if (longest <= IN_PLACE_MS) return { content: `${duration(longest)} have passed.${job ? ` Job ${jobId} is still running.` : ''}` };
  }
  if (ctx.isSubagent) return { content: `${job ? `Job ${jobId} is still running.` : 'Still waiting.'} Tell the agent that started you if this needs a longer wait.` };
  const wake: Wake = {
    version: 1, sessionId: ctx.sessionId, runId: ctx.runId, projectRoot: ctx.root, projectName: ctx.projectId, reason: reason.slice(0, 600),
    armedAt: now, dueAt: until, count: 1, quiet: 0,
    ...(jobId ? { jobId, jobFrom, ...(str(pattern) ? { pattern: str(pattern) } : {}) } : {}), ...(file ? { path: file, stamp } : {}), ...(forRunId ? { forRunId } : {}),
    ...(checksRef ? { ci: { ref: checksRef } } : {}), ...(address ? { address: { url: address, expect: expectText } } : {}),
  };
  // The wait this one replaces, read before it is saved over.
  const replaced = await loadWake(ctx.sessionId).catch(() => null);
  // Stored before the model is told it is asleep: a wait that cannot be kept is refused, so nothing is promised that nothing will keep.
  try {
    await saveWake(wake);
  } catch {
    return refuse('The wait could not be saved, so nothing would wake this conversation, and you are still awake. Try the wait again. If it keeps failing, the disk may be full: say so to the person.');
  }
  asleep.set(ctx.runId, wake);
  const events = [jobId && (pattern ? `job ${jobId} writes /${str(pattern)}/ or ends` : `job ${jobId} ends`), file && `${file} changes`, forRunId && `run ${forRunId} ends`, checksRef && `the checks on ${checksRef} finish`, address && `${address} shows "${expectText}"`].filter(Boolean).join(', or ');
  const seen = !look ? '' : look.outcome === 'no_checks' ? ` No checks have started on ${checksRef} yet. Codoptic will say so if none start within 15 minutes.` : look.outcome === 'passed' ? ` The checks passed on this look. A second look 30 seconds later confirms it before this wakes you.` : ` ${(look.facts.split('\n')[0] ?? '').trim()}`;
  const replaces = replaced ? `This replaces the wait for ${replaced.reason}. ` : '';
  const since = watching ? ` Waiting since ${localTime(now)}.` : '';
  return { content: `${replaces}Asleep until ${localTime(until)}${events ? `, or until ${events}` : ''}. ${reason}${since}${seen}` };
}

/** Waits here. Null when the time ran out. */
async function here(input: { ms: number; jobId?: string; from?: number; pattern: string; changed?: () => Promise<boolean> }, ctx: CodeAgentContext): Promise<'job' | 'file' | 'message' | null> {
  const stop = new AbortController();
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, stop.signal]) : stop.signal;
  let message = false;
  const off = onMessageArrival(ctx.runId, () => { message = true; stop.abort(); });
  const end = Date.now() + input.ms;
  try {
    let from = input.from ?? 0;
    while (!signal.aborted && Date.now() < end) {
      if (input.jobId) {
        const step = await waitForJob(input.jobId, from, end - Date.now(), signal);
        const job = getBackgroundJob(input.jobId);
        if (!job || job.done) return 'job';
        const total = job.totalChars ?? job.output.length;
        if (step === 'output' && input.pattern && safeTest(input.pattern, 'm', job.output.slice(-(total - (input.from ?? 0))))) return 'job';
        from = total;
      } else {
        await sleep(Math.max(1, Math.min(input.changed ? 2_000 : input.ms, end - Date.now())), undefined, { signal }).catch(() => undefined);
        if (await input.changed?.()) return 'file';
      }
    }
    return message ? 'message' : null;
  } finally {
    off();
  }
}

export const localTime = (at: number): string => new Date(at).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** The owner a monitor's job is handed to when its run ends, so the run ending does not stop the watch. */
const monitorOwner = (id: string) => `monitor:${id}`;
const monitorDeps: MonitorDeps = { now: () => Date.now(), wake: (sessionId, runId, message, notice) => wakeFromPullRequest(sessionId, runId, message, notice), tellLost: tellPersonLost };

/**
 * `monitor`: watches a background command's output, a file, or a command run at an interval, and wakes the conversation with each
 * batch of new lines until it is stopped. The command at an interval goes through run_command, so approvals and policy apply.
 */
export async function monitorTool(call: ToolCall, ctx: CodeAgentContext, host: unknown, run: (host: unknown, call: ToolCall, ctx: CodeAgentContext) => Promise<ToolExecutionResult>): Promise<ToolExecutionResult> {
  if (ctx.isSubagent) return refuse('A helper cannot start a monitor. Report what to watch, and the agent that started you will watch it.');
  const input = call.input;
  const stopId = str(input.stop).trim();
  if (stopId) {
    const stopped = await stopMonitor(ctx.sessionId, stopId);
    if (!stopped) return refuse(`No monitor ${stopId} in this conversation. monitor {"list":true} shows them.`);
    if (stopped.ownsJob && stopped.jobId) stopJobsOf(monitorOwner(stopped.id));
    return { content: `Stopped monitor ${stopped.id}: ${stopped.reason}` };
  }
  if (input.list === true) {
    const mine = await monitorsOf(ctx.sessionId);
    if (!mine.length) return { content: 'No monitors are running in this conversation.' };
    return { content: mine.map((monitor) => `${monitor.id}  ${monitor.kind === 'job' ? `job ${monitor.jobId}` : monitor.path}  ${monitor.reason}`).join('\n') };
  }
  const reason = str(input.reason).trim();
  if (!reason) return refuse('Say in reason what the monitor watches for and what you will do with it.');
  const jobId = str(input.jobId).trim();
  const file = str(input.path).trim();
  const command = str(input.command).trim();
  const pattern = str(input.pattern).trim() || undefined;
  const every = typeof input.everyMinutes === 'number' ? input.everyMinutes : 0;
  const given = [jobId, file, command].filter(Boolean).length;
  if (given !== 1) return refuse('Give exactly one of jobId (a background job of this run), path (a file or folder in the project) or command (with everyMinutes).');
  if (pattern && !jobId) return refuse('A pattern goes with jobId: it picks which lines wake the conversation.');
  if (pattern && !safeTest(pattern, 'm', '')) return refuse(`The pattern "${pattern}" is not a usable regular expression.`);
  const base = { sessionId: ctx.sessionId, runId: ctx.runId, projectRoot: ctx.root, projectName: ctx.projectId, reason: reason.slice(0, 600) };
  if (file) {
    if (path.isAbsolute(file) || !isInsideReal(ctx.root, path.join(ctx.root, file))) return refuse('path has to be a file or folder in this project, from its root.');
    const monitor = await startMonitor({ ...base, id: monitorId(), source: { kind: 'file', path: file } }, monitorDeps);
    return { content: `Watching ${monitor.path} from now. Each change wakes this conversation. Stop it with monitor {"stop":"${monitor.id}"}.` };
  }
  if (jobId) {
    const job = getBackgroundJob(jobId);
    if (!job || job.runId !== ctx.runId) return refuse(`No background job "${jobId}" in this run. job_list shows them.`);
    const id = monitorId();
    adoptJob(jobId, monitorOwner(id));
    const monitor = await startMonitor({ ...base, id, source: { kind: 'job', jobId, pattern } }, monitorDeps);
    return { content: `Watching job ${jobId}${pattern ? ` for /${pattern}/` : ''}. New lines wake this conversation in batches. It stops when the job ends. Stop it sooner with monitor {"stop":"${monitor.id}"}.` };
  }
  if (!(every >= 1)) return refuse('A command needs everyMinutes (1 or more): how often it runs.');
  const minutes = Math.min(1440, Math.round(every));
  const id = monitorId();
  // Each time, the lines its last run did not print: a check that goes from passing to failing and back is news both times.
  const script = `: "codoptic monitor ${id}"; last=$(mktemp "\${TMPDIR:-/tmp}/codoptic-monitor.XXXXXX"); now=$(mktemp "\${TMPDIR:-/tmp}/codoptic-monitor.XXXXXX"); while :; do ( ${command}\n) > "$now" 2>&1; grep -vxFf "$last" "$now"; cp "$now" "$last"; sleep ${minutes * 60}; done`;
  const started = await run(host, { id: `${call.id}-run`, name: 'run_command', input: { command: script, background: true, reason } }, ctx);
  if (started.isError) return started;
  const job = backgroundJobsOfRun(ctx.runId).filter((item) => item.command.includes(`codoptic monitor ${id}`)).at(-1);
  if (!job) return refuse('The command started, but its job could not be found, so the monitor was not set.');
  adoptJob(job.jobId, monitorOwner(id));
  const monitor = await startMonitor({ ...base, id, source: { kind: 'job', jobId: job.jobId, ownsJob: true } }, monitorDeps);
  return { content: `Running "${command.slice(0, 120)}" every ${minutes} min. Lines that its last run did not print wake this conversation. Stop it with monitor {"stop":"${monitor.id}"}.` };
}

const monitorId = (): string => `mon-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
