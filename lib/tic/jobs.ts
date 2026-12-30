/**
 * Jobs: long work that runs beside the chat. Each job has a short name, a state, one progress line, a trail of steps and
 * the chat it came from. Jobs are kept in the Tic's folder, so a list survives a restart: a job still running then is
 * marked lost and says so. A job that needs the browser, a screen or a file waits while another one holds it.
 */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { sendToChannel } from './channelReplies';
import { shared } from './shared';
import { newId, ticFolder } from './store';
import type { ReplyTo } from './types';

export type JobKind = 'research' | 'browser' | 'task';
export type JobState = 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'lost';
export type JobHold = 'browser' | 'screen' | 'file';

/** One step a long browser or screen task took, so a person can see how far it got and what it will do next. */
export interface TrailStep { at: number; page: string; did: string; changed: boolean; next: string }

export interface Job {
  id: string;
  name: string;
  kind: JobKind;
  state: JobState;
  progress: string;
  summary?: string;
  thread?: string;
  channel?: ReplyTo;
  holds?: JobHold;
  startedAt: number;
  updatedAt: number;
  trail: TrailStep[];
}

export interface JobRun {
  signal: AbortSignal;
  progress(line: string): Promise<void>;
  trail(step: Omit<TrailStep, 'at'>): Promise<void>;
}

export interface JobOutcome { state: 'done' | 'failed'; summary: string }

export interface JobSpec {
  name: string;
  kind: JobKind;
  thread?: string;
  channel?: ReplyTo;
  holds?: JobHold;
  run: (run: JobRun) => Promise<JobOutcome>;
}

const TRAIL_MAX = 50;
const LOST = 'Tic stopped before this finished. Ask again to start it.';

/** Jobs running in this process, by id, and the run each one is waiting on. */
const controllers = shared('jobs.controllers', () => new Map<string, AbortController>());
const pending = shared('jobs.pending', () => new Map<string, { ticId: string; work: Promise<void> }>());
const holders = shared('jobs.holders', () => new Map<string, { jobId: string; name: string }>());
const queues = shared('jobs.queues', () => new Map<string, Array<{ jobId: string; start: () => void }>>());
const chains = shared('jobs.chains', () => new Map<string, Promise<unknown>>());

const fileOf = (ticId: string) => path.join(ticFolder(ticId), 'jobs.json');

async function readJobs(ticId: string): Promise<Job[]> {
  try {
    const parsed = JSON.parse(await readFile(fileOf(ticId), 'utf8')) as { jobs?: Job[] };
    return parsed.jobs ?? [];
  } catch {
    return [];
  }
}

/** Every change to the list runs after the one before it, so two jobs never overwrite each other's record. */
async function updateJobs<T>(ticId: string, change: (jobs: Job[]) => T): Promise<T> {
  const run = (chains.get(ticId) ?? Promise.resolve()).then(async () => {
    const jobs = await readJobs(ticId);
    const result = change(jobs);
    await mkdir(ticFolder(ticId), { recursive: true });
    await writeFileAtomic(fileOf(ticId), JSON.stringify({ jobs }, null, 2), 0o600);
    return result;
  });
  chains.set(ticId, run.catch(() => undefined));
  return run;
}

async function patch(ticId: string, jobId: string, change: Partial<Job>): Promise<void> {
  await updateJobs(ticId, (jobs) => {
    const job = jobs.find((item) => item.id === jobId);
    if (job) Object.assign(job, change, { updatedAt: Date.now() });
  });
}

const holdKey = (ticId: string, hold: JobHold) => `${ticId}:${hold}`;

export async function listJobs(ticId: string): Promise<Job[]> {
  return readJobs(ticId);
}

export async function startJob(ticId: string, spec: JobSpec): Promise<Job> {
  const holder = spec.holds ? holders.get(holdKey(ticId, spec.holds)) : undefined;
  const now = Date.now();
  const job: Job = {
    id: newId('job'),
    name: spec.name,
    kind: spec.kind,
    state: holder ? 'waiting' : 'running',
    progress: holder ? `Waiting: “${holder.name}” is using the ${spec.holds}.` : 'Starting.',
    startedAt: now,
    updatedAt: now,
    trail: [],
    ...(spec.thread ? { thread: spec.thread } : {}),
    ...(spec.channel ? { channel: spec.channel } : {}),
    ...(spec.holds ? { holds: spec.holds } : {}),
  };
  await updateJobs(ticId, (jobs) => { jobs.push(job); });
  if (spec.channel) {
    const note = holder ? job.progress : 'I will message you when it is done.';
    await sendToChannel(ticId, spec.channel, `Started ${spec.name}. ${note} Ask “how far is it?” any time.`).catch(() => false);
  }
  const start = () => {
    const work = execute(ticId, job.id, spec);
    pending.set(job.id, { ticId, work });
    void work.finally(() => pending.delete(job.id));
  };
  if (holder && spec.holds) {
    const key = holdKey(ticId, spec.holds);
    queues.set(key, [...(queues.get(key) ?? []), { jobId: job.id, start }]);
  } else {
    start();
  }
  return job;
}

async function execute(ticId: string, jobId: string, spec: JobSpec): Promise<void> {
  const controller = new AbortController();
  controllers.set(jobId, controller);
  if (spec.holds) holders.set(holdKey(ticId, spec.holds), { jobId, name: spec.name });
  if (spec.holds) await patch(ticId, jobId, { state: 'running', progress: 'Working.' });
  let outcome: { state: JobState; summary: string };
  try {
    const result = await spec.run({
      signal: controller.signal,
      progress: (line) => patch(ticId, jobId, { progress: line.slice(0, 200) }),
      trail: (step) => appendTrail(ticId, jobId, step),
    });
    outcome = controller.signal.aborted ? { state: 'stopped', summary: 'Stopped.' } : result;
  } catch (error) {
    outcome = controller.signal.aborted
      ? { state: 'stopped', summary: 'Stopped.' }
      : { state: 'failed', summary: `${spec.name} failed: ${(error instanceof Error ? error.message : 'unknown error').slice(0, 160)}` };
  }
  controllers.delete(jobId);
  await patch(ticId, jobId, { state: outcome.state, summary: outcome.summary, progress: outcome.summary });
  if (spec.holds) {
    const key = holdKey(ticId, spec.holds);
    if (holders.get(key)?.jobId === jobId) holders.delete(key);
    const next = (queues.get(key) ?? []).shift();
    if (next) next.start();
  }
  if (spec.channel) await sendToChannel(ticId, spec.channel, outcome.summary).catch(() => false);
}

/** Stops a job. A running one is asked to stop and is marked stopped now; a waiting one is taken out of its queue. */
export async function stopJob(ticId: string, jobId: string): Promise<Job | null> {
  const job = (await readJobs(ticId)).find((item) => item.id === jobId);
  if (!job || !['running', 'waiting'].includes(job.state)) return job ?? null;
  if (job.state === 'waiting' && job.holds) {
    const key = holdKey(ticId, job.holds);
    queues.set(key, (queues.get(key) ?? []).filter((item) => item.jobId !== jobId));
  }
  controllers.get(jobId)?.abort();
  await patch(ticId, jobId, { state: 'stopped', summary: 'Stopped.', progress: 'Stopped.' });
  return (await readJobs(ticId)).find((item) => item.id === jobId) ?? null;
}

export async function appendTrail(ticId: string, jobId: string, step: Omit<TrailStep, 'at'>): Promise<void> {
  await updateJobs(ticId, (jobs) => {
    const job = jobs.find((item) => item.id === jobId);
    if (job) job.trail = [...job.trail, { at: Date.now(), ...step }].slice(-TRAIL_MAX);
  });
}

export async function readTrail(ticId: string, jobId: string): Promise<TrailStep[]> {
  return (await readJobs(ticId)).find((item) => item.id === jobId)?.trail ?? [];
}

/** At start-up: a job left running or waiting by a previous process is marked lost, and the list says so. */
export async function recoverJobs(ticId: string): Promise<Job[]> {
  return updateJobs(ticId, (jobs) => {
    const lost: Job[] = [];
    for (const job of jobs) {
      if ((job.state === 'running' || job.state === 'waiting') && !controllers.has(job.id) && !pending.has(job.id)) {
        job.state = 'lost';
        job.progress = LOST;
        job.updatedAt = Date.now();
        lost.push({ ...job });
      }
    }
    return lost;
  });
}

/** Test and shutdown helper: waits until the jobs of this Tic have finished, including ones started by a finish. */
export async function waitForJobs(ticId: string): Promise<void> {
  for (;;) {
    const mine = [...pending.values()].filter((item) => item.ticId === ticId).map((item) => item.work);
    if (!mine.length) return;
    await Promise.all(mine);
  }
}

const SKIP = new Set(['the', 'a', 'an', 'one', 'job', 'task']);

/** The job whose name or kind has all the words given (ignoring "the", "one", "job"). */
export function jobNamed(jobs: Pick<Job, 'id' | 'name' | 'kind'>[], words: string): Pick<Job, 'id' | 'name' | 'kind'> | undefined {
  const wanted = words.toLowerCase().split(/\s+/).filter((word) => word && !SKIP.has(word));
  if (!wanted.length) return undefined;
  return jobs.find((job) => wanted.every((word) => `${job.name} ${job.kind}`.toLowerCase().includes(word)));
}

/** A short name from the request: what it is about, in at most four words. */
export function shortName(request: string): string {
  const words = request.trim().replace(/[.?!]+$/u, '')
    .replace(/^(please\s+)?(can you\s+|could you\s+)?(deep\s+)?(research|look into|find out about|find out|investigate|check)\s+/i, '')
    .replace(/^(on|about|into)\s+/i, '')
    .replace(/^the\s+/i, '')
    .split(/\s+/).filter(Boolean).slice(0, 4).join(' ');
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Task';
}
