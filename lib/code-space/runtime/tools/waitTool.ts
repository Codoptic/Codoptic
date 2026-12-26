import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ToolCall } from '@/lib/agent/providers';
import { processShared } from '@/lib/processShared';
import { getBackgroundJob, waitForJob } from '../backgroundJobs';
import { isInsideReal } from '../realPath';
import { hasEnded, readRunRecord } from '../runIndex';
import { getRunAbortSignal } from '../runAbortRegistry';
import { onMessageArrival } from '../steerQueue';
import { safeTest } from '../safeRegex';
import { cancelWake, duration } from '../wakes/dispatcher';
import type { Wake } from '../wakes/store';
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

export async function waitFor(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const { minutes, pattern } = call.input;
  const [reason, at, jobId, file, forRunId] = ['reason', 'at', 'jobId', 'path', 'runId'].map((name) => str(call.input[name]).trim()) as [string, string, string, string, string];
  if (ctx.isSubagent) return refuse('A helper cannot wait. Report what you are waiting for, and the agent that started you will wait for it.');
  if (call.input.cancel === true) {
    const wake = await cancelWake(ctx.sessionId, ctx.runId);
    return { content: wake ? `Called off. This conversation no longer wakes for: ${wake.reason}` : 'Nothing was going to wake this conversation.' };
  }
  if (!reason) return refuse('Say in reason what you are waiting for and what you will do then: you read it when you wake.');
  const now = Date.now();
  let ms: number | undefined;
  if (typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0) ms = minutes * 60_000;
  else if (at) {
    const time = new Date(at).getTime();
    if (!Number.isFinite(time)) return refuse(`"${at}" is not a date and time. Use this Mac's local time, for example 2026-12-27T09:00. It is now ${localTime(now)}.`);
    if (time <= now) return refuse(`${at} has passed. It is now ${localTime(now)}.`);
    ms = time - now;
  }
  if (ms === undefined && !jobId && !file && !forRunId) return refuse('Say what to wait for: minutes, at, jobId, path or runId.');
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
  const longest = Math.min(ms ?? EVENT_WAIT_MS, LONGEST_WAIT_MS);
  const until = now + longest;
  const jobFrom = job ? (job.totalChars ?? job.output.length) : undefined;
  const stamp = file ? await stampOf(ctx.root, file) : undefined;

  if (job || longest <= IN_PLACE_MS) {
    const happened = await here({ ms: Math.min(longest, IN_PLACE_MS), jobId: job?.jobId, from: jobFrom, pattern: str(pattern), changed: file ? async () => (await stampOf(ctx.root, file)) !== stamp : undefined }, ctx);
    if (happened) return { content: happened === 'job' ? `Job ${jobId} ${job!.done ? 'has ended' : 'wrote what you wait for'}. Read it with job_output.` : happened === 'file' ? `${file} changed.` : 'A message from the person arrived. Read it before you go on.' };
    if (ctx.signal?.aborted) return refuse('Stopped.');
    if (longest <= IN_PLACE_MS) return { content: `${duration(longest)} have passed.${job ? ` Job ${jobId} is still running.` : ''}` };
  }
  asleep.set(ctx.runId, {
    version: 1, sessionId: ctx.sessionId, runId: ctx.runId, projectRoot: ctx.root, projectName: ctx.projectId, reason: reason.slice(0, 600),
    armedAt: now, dueAt: until, count: 1, quiet: 0,
    ...(jobId ? { jobId, jobFrom, ...(str(pattern) ? { pattern: str(pattern) } : {}) } : {}), ...(file ? { path: file, stamp } : {}), ...(forRunId ? { forRunId } : {}),
  });
  const events = [jobId && (pattern ? `job ${jobId} writes /${str(pattern)}/ or ends` : `job ${jobId} ends`), file && `${file} changes`, forRunId && `run ${forRunId} ends`].filter(Boolean).join(', or ');
  return { content: `Asleep until ${localTime(until)}${events ? `, or until ${events}` : ''}. ${reason}` };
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
