/**
 * Jobs: long work that runs beside the chat. Each job has a short name, a state, one progress line, a trail of steps and
 * the chat it came from. Jobs are kept in the Tic's folder, so a list survives a restart: a job still running then is
 * marked lost and says so. A job that needs the browser, a screen or a file waits while another one holds it.
 */
import type { GoalState } from './goal';
import { mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { sendToChannel } from './channelReplies';
import { finishProgress, progressWords, showProgress, startProgress } from './jobProgress';
import { shared } from './shared';
import { newId, ticFolder } from './store';
import type { ReplyTo } from './types';

export type JobKind = 'research' | 'browser' | 'task' | 'goal' | 'compare';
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
  /** What the person asked for, saved so the job can be started again after a restart. */
  request?: string;
  /** Set when the job runs on the local model only, because the conversation held private data. A restart keeps that route. */
  local?: boolean;
  /** True only when running again from the start changes nothing outside Tic. Set by the job that knows; false when unsure. */
  safe?: boolean;
  /** The id of the record this job watches, such as a research report, so a restart can read its outcome. */
  recordId?: string;
  /** A goal's state after its last turn or check: what was done, the last reason, and any question for the person. */
  goal?: GoalState;
  /** Set by a restart: its chat has not yet been told what became of this job. Cleared when it is told, once. */
  pendingNotice?: boolean;
  /** When the chat was told about the restart. A bare "continue" acts only while nothing from Tic came after it. */
  noticedAt?: number;
}

export interface JobRun {
  /** This job's id, so the run can save its own state. */
  id: string;
  signal: AbortSignal;
  /** The job waits for the person, with the question it waits on. Stop still ends it. */
  waiting(question: string): Promise<void>;
  /** The job carries on after a wait. */
  resumed(): Promise<void>;
  progress(line: string): Promise<void>;
  trail(step: Omit<TrailStep, 'at'>): Promise<void>;
  record(recordId: string): Promise<void>;
}

export interface JobOutcome {
  state: 'done' | 'failed';
  summary: string;
  /** What is said when the job is stopped part way: the work that finished is kept, and its words say so. Default: "Stopped.". */
  stopped?: string;
}

/** A job as the job page shows it: its steps are the last few, and Continue is offered only when it can run again safely. */
export interface TicJobView extends Job {
  canContinue: boolean;
}

export interface JobSpec {
  name: string;
  kind: JobKind;
  thread?: string;
  channel?: ReplyTo;
  holds?: JobHold;
  request?: string;
  safe?: boolean;
  local?: boolean;
  /** Starting a lost or stopped job again: its row is reused (same id, same steps), so the list keeps one row for one job. */
  reuseId?: string;
  run: (run: JobRun) => Promise<JobOutcome>;
}

const TRAIL_MAX = 50;
const LOST = 'Tic stopped before this finished. Ask again to start it.';

/** What a person is told about a job cut off by a restart. Jobs saved before "safe" existed keep the plain line. */
function lostWords(job: Job): string {
  if (job.safe === undefined) return LOST;
  const got = job.progress.replace(/\.?$/u, '.');
  if (job.safe) return `Tic stopped before this finished. It had got as far as: ${got} Say “continue ${job.name}” to start it again.`;
  return `Tic stopped before this finished, and what it changed is not known, so it has not run again. It had got as far as: ${got} Tell me if you want it started again.`;
}

/** Starts a lost job again from what was saved. Registered per kind by the code that knows how to run it. */
export type Restart = (ticId: string, job: Job) => Promise<Job>;
const restarters = shared('jobs.restarters', () => new Map<JobKind, Restart>());
export function registerRestart(kind: JobKind, restart: Restart): void {
  restarters.set(kind, restart);
}

/** Jobs running in this process, by id, and the run each one is waiting on. */
const controllers = shared('jobs.controllers', () => new Map<string, AbortController>());
const pending = shared('jobs.pending', () => new Map<string, { ticId: string; work: Promise<void> }>());
const holders = shared('jobs.holders', () => new Map<string, { jobId: string; name: string }>());
const queues = shared('jobs.queues', () => new Map<string, Array<{ jobId: string; name: string; start: () => void }>>());
const chains = shared('jobs.chains', () => new Map<string, Promise<unknown>>());
/** Jobs this process has started and not yet ended (running or waiting), and what is waiting for each to end. */
const active = shared('jobs.active', () => new Set<string>());
const endWaiters = shared('jobs.endWaiters', () => new Map<string, Array<() => void>>());

function markEnded(jobId: string): void {
  active.delete(jobId);
  for (const resolve of endWaiters.get(jobId) ?? []) resolve();
  endWaiters.delete(jobId);
}

/**
 * Resolves when the job has ended (done, failed, stopped), or at once when this process is not running it. Synchronous in its
 * check, so a job that ends at any moment is never waited for forever.
 */
export function waitForJobEnd(jobId: string): Promise<void> {
  if (!active.has(jobId)) return Promise.resolve();
  return new Promise((resolve) => endWaiters.set(jobId, [...(endWaiters.get(jobId) ?? []), resolve]));
}

const fileOf = (ticId: string) => path.join(ticFolder(ticId), 'jobs.json');

async function readJobs(ticId: string): Promise<Job[]> {
  const file = fileOf(ticId);
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  try {
    const parsed = JSON.parse(raw) as { jobs?: unknown };
    if (parsed.jobs !== undefined && !Array.isArray(parsed.jobs)) throw new Error('jobs is not a list');
    return (parsed.jobs as Job[] | undefined) ?? [];
  } catch {
    // Kept aside, not overwritten: the next save would otherwise write an empty list over what was there.
    const aside = `${file}.corrupt-${Date.now()}`;
    await rename(file, aside).catch(() => undefined);
    console.warn(`Tic’s jobs file could not be read. It is kept at ${aside}, and the list starts empty.`);
    return [];
  }
}

/** Finished jobs kept in the list; a running, waiting or lost job is always kept. */
const FINISHED_KEPT = 50;

function pruned(jobs: Job[]): Job[] {
  const finished = jobs.filter((job) => job.state === 'done' || job.state === 'failed' || job.state === 'stopped');
  if (finished.length <= FINISHED_KEPT) return jobs;
  const keep = new Set([...finished].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, FINISHED_KEPT).map((job) => job.id));
  return jobs.filter((job) => !finished.includes(job) || keep.has(job.id));
}

/** Every change to the list runs after the one before it, so two jobs never overwrite each other's record. */
async function updateJobs<T>(ticId: string, change: (jobs: Job[]) => T): Promise<T> {
  const run = (chains.get(ticId) ?? Promise.resolve()).then(async () => {
    const jobs = await readJobs(ticId);
    const result = change(jobs);
    await mkdir(ticFolder(ticId), { recursive: true });
    await writeFileAtomic(fileOf(ticId), JSON.stringify({ jobs: pruned(jobs) }, null, 2), 0o600);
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

/** Records that the chat has been told about a restart of this job, so it is not told again. */
export async function markNoticed(ticId: string, jobId: string): Promise<void> {
  await patch(ticId, jobId, { pendingNotice: false, noticedAt: Date.now() });
}

const holdKey = (ticId: string, hold: JobHold) => `${ticId}:${hold}`;

export async function listJobs(ticId: string): Promise<Job[]> {
  return readJobs(ticId);
}

/** How long a job waits for its first chat message. A chat that hangs must not hold the work back. */
const FIRST_MESSAGE_MS = 5_000;

function atMost(work: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer));
}

export async function startJob(ticId: string, spec: JobSpec): Promise<Job> {
  // Read before the claim below, which must stay in one synchronous step with the holder check.
  const previous = spec.reuseId ? (await readJobs(ticId)).find((item) => item.id === spec.reuseId) : undefined;
  const key = spec.holds ? holdKey(ticId, spec.holds) : undefined;
  // The check and the claim (or the queue) happen in this one synchronous step, so no other job can slip in between them.
  const holder = key ? holders.get(key) : undefined;
  const now = Date.now();
  const fresh: Job = {
    id: newId('job'),
    name: spec.name,
    kind: spec.kind,
    state: holder ? 'waiting' : 'running',
    progress: holder ? `Waiting: “${holder.name}” is using the ${spec.holds}.` : 'Starting.',
    startedAt: now,
    updatedAt: now,
    trail: [],
    safe: spec.safe ?? false,
    ...(spec.request ? { request: spec.request } : {}),
    ...(spec.local ? { local: true } : {}),
    ...(spec.thread ? { thread: spec.thread } : {}),
    ...(spec.channel ? { channel: spec.channel } : {}),
    ...(spec.holds ? { holds: spec.holds } : {}),
  };
  // A job started again keeps its row, its steps and its start time; the old end words and restart notice go.
  const job: Job = previous
    ? { ...previous, state: fresh.state, progress: fresh.progress, updatedAt: now, summary: undefined, pendingNotice: undefined, noticedAt: undefined, safe: fresh.safe, ...(spec.request ? { request: spec.request } : {}), ...(spec.channel ? { channel: spec.channel } : {}), ...(spec.thread ? { thread: spec.thread } : {}) }
    : fresh;
  const saved = updateJobs(ticId, (jobs) => {
    const at = jobs.findIndex((item) => item.id === job.id);
    if (at >= 0) jobs[at] = job;
    else jobs.push(job);
  });
  active.add(job.id);
  const channel = spec.channel;
  // A chat that can edit shows the job in one message from its start. That message is sent before the run begins, so a run that
  // ends at once still finds it to change to its result. Started after the run, a fast finish left "Starting" on screen (Linux, 31 Dec 2026).
  const shownStart = channel ? saved.then(() => startProgress(ticId, job.id, channel, spec.thread, progressWords(spec.name, job.progress)).catch(() => false)) : undefined;
  const start = () => {
    const work = saved.then(() => (shownStart ? atMost(shownStart, FIRST_MESSAGE_MS) : undefined)).then(() => execute(ticId, job.id, spec));
    pending.set(job.id, { ticId, work });
    void work.finally(() => pending.delete(job.id));
  };
  if (key && holder) {
    queues.set(key, [...(queues.get(key) ?? []), { jobId: job.id, name: spec.name, start }]);
  } else {
    if (key) holders.set(key, { jobId: job.id, name: spec.name });
    start();
  }
  await saved;
  if (channel) {
    // A chat that can edit shows the job in one message from here on; any other chat is told it started.
    const shownAtStart = await shownStart;
    if (!shownAtStart) {
      const note = holder ? job.progress : 'I will message you when it is done.';
      await sendToChannel(ticId, channel, `Started ${spec.name}. ${note} Ask “how far is it?” any time.`).catch(() => false);
    }
  }
  return job;
}

async function execute(ticId: string, jobId: string, spec: JobSpec): Promise<void> {
  const controller = new AbortController();
  controllers.set(jobId, controller);
  if (spec.holds) await patch(ticId, jobId, { state: 'running', progress: 'Working.' });
  let outcome: { state: JobState; summary: string };
  try {
    // Stopped while its hold was being saved: the run never begins, so it cannot wait on an abort that has already happened.
    if (controller.signal.aborted) throw new Error('Stopped before it began.');
    const result = await spec.run({
      id: jobId,
      signal: controller.signal,
      waiting: (question) => patch(ticId, jobId, { state: 'waiting', progress: `Waiting for you: ${question.slice(0, 160)}` }),
      resumed: () => patch(ticId, jobId, { state: 'running', progress: 'Working.' }),
      progress: async (line) => {
        await patch(ticId, jobId, { progress: line.slice(0, 200) });
        if (spec.channel) await showProgress(ticId, jobId, progressWords(spec.name, line.slice(0, 200)));
      },
      trail: (step) => appendTrail(ticId, jobId, step),
      record: (recordId) => patch(ticId, jobId, { recordId }),
    });
    outcome = controller.signal.aborted ? { state: 'stopped', summary: result.stopped ?? 'Stopped.' } : result;
  } catch (error) {
    outcome = controller.signal.aborted
      ? { state: 'stopped', summary: 'Stopped.' }
      : { state: 'failed', summary: `${spec.name} failed: ${(error instanceof Error ? error.message : 'unknown error').slice(0, 160)}` };
  }
  controllers.delete(jobId);
  await patch(ticId, jobId, { state: outcome.state, summary: outcome.summary, progress: outcome.summary });
  markEnded(jobId);
  if (spec.holds) {
    const key = holdKey(ticId, spec.holds);
    if (holders.get(key)?.jobId === jobId) {
      // The hold passes to the next job in the same step, so a job added meanwhile never finds it free and then queues behind nothing.
      const next = (queues.get(key) ?? []).shift();
      if (next) {
        holders.set(key, { jobId: next.jobId, name: next.name });
        next.start();
      } else {
        holders.delete(key);
      }
    }
  }
  if (spec.channel) {
    // The progress message ends as one short line (an edit makes no notification); the result is a new message, sent as usual.
    const word = outcome.state === 'done' ? 'Done' : outcome.state === 'stopped' ? 'Stopped' : 'Failed';
    await finishProgress(ticId, jobId, `${word}: ${spec.name}.`).catch(() => false);
    await sendToChannel(ticId, spec.channel, outcome.summary).catch(() => false);
  }
}

/** Stops a job. A running one is asked to stop and is marked stopped now; a waiting one is taken out of its queue. */
export async function stopJob(ticId: string, jobId: string): Promise<Job | null> {
  const job = (await readJobs(ticId)).find((item) => item.id === jobId);
  if (!job || !['running', 'waiting'].includes(job.state)) return job ?? null;
  if (job.state === 'waiting' && job.holds) {
    const key = holdKey(ticId, job.holds);
    queues.set(key, (queues.get(key) ?? []).filter((item) => item.jobId !== jobId));
    // A waiting job never runs, so nothing else would end it.
    markEnded(jobId);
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

/**
 * At start-up: a job left running or waiting by a previous process is marked lost, and the list says what it had got to. When
 * `outcome` can read the record the job watches and it has finished, the job takes that outcome instead: nothing is run again.
 */
export async function recoverJobs(ticId: string, outcome?: (job: Job) => Promise<JobOutcome | null>): Promise<Job[]> {
  const orphans = (await readJobs(ticId)).filter((job) => (job.state === 'running' || job.state === 'waiting') && !controllers.has(job.id) && !pending.has(job.id));
  const finished = new Map<string, JobOutcome>();
  for (const job of orphans) {
    const found = job.recordId && outcome ? await outcome(job).catch(() => null) : null;
    if (found) finished.set(job.id, found);
  }
  return updateJobs(ticId, (jobs) => {
    const changed: Job[] = [];
    for (const job of jobs) {
      if ((job.state === 'running' || job.state === 'waiting') && !controllers.has(job.id) && !pending.has(job.id)) {
        const done = finished.get(job.id);
        if (done) {
          job.state = done.state;
          job.summary = done.summary;
          job.progress = done.summary;
        } else {
          job.state = 'lost';
          job.progress = lostWords(job);
        }
        // A goal is carried on by the restart itself (service.ts), so it does not also tell its chat to continue it. A comparison
        // is told once by its own notice (tools/agents.ts), which says how many runs had finished.
        if (job.channel && job.kind !== 'goal' && job.kind !== 'compare') job.pendingNotice = true;
        job.updatedAt = Date.now();
        changed.push({ ...job });
      }
    }
    return changed;
  });
}

/** What a chat is told after a restart, one short notice per job. `continuable` means the chat can offer Continue. */
export function noticeWords(job: Job): { text: string; continuable: boolean } {
  if (job.state !== 'lost') return { text: job.summary ?? job.progress, continuable: false };
  const name = job.name;
  if (job.safe === undefined) return { text: `Tic restarted while “${name}” was running. Ask again to start it.`, continuable: false };
  if (job.safe === false) return { text: `Tic restarted while “${name}” was running. What it changed is not known, so it has not run again. Tell me if you want it started again.`, continuable: false };
  const got = job.progress.replace(/\.?$/u, '.');
  return { text: `Tic restarted while “${name}” was running. It had got as far as: ${got} Say “continue ${name}” to start it again.`, continuable: Boolean(job.request) };
}

/** Takes the restart notices waiting for one chat app: each job is handed out once, then not again. */
export async function takeJobNotices(ticId: string, channel: ReplyTo['channel']): Promise<Array<{ job: Job; text: string; continuable: boolean }>> {
  return updateJobs(ticId, (jobs) => {
    const out: Array<{ job: Job; text: string; continuable: boolean }> = [];
    for (const job of jobs) {
      if (!job.pendingNotice || job.channel?.channel !== channel) continue;
      job.pendingNotice = false;
      job.noticedAt = Date.now();
      out.push({ job: { ...job }, ...noticeWords(job) });
    }
    return out;
  });
}

export type ContinueResult = { started: Job } | { refused: 'changed' | 'no-request' | 'no-restart' };

/** Starts a lost job again from its saved request. Refused when it changed something (its outcome is not known) or cannot be rebuilt. */
export async function continueJob(ticId: string, job: Job): Promise<ContinueResult> {
  const goal = job.kind === 'goal' && Boolean(job.goal);
  if (job.safe === false && !goal) return { refused: 'changed' };
  if (!job.request || (job.safe !== true && !goal)) return { refused: 'no-request' };
  const restart = restarters.get(job.kind);
  if (!restart) return { refused: 'no-restart' };
  return { started: await restart(ticId, job) };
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

/** The jobs as the job page shows them: the last steps only, and Continue only for a job that can run again safely. */
export async function jobViews(ticId: string): Promise<TicJobView[]> {
  return (await listJobs(ticId)).map((job) => ({
    ...job,
    trail: job.trail.slice(-20),
    // A goal is continued from its saved state: each of its turns was saved, and its engine never repeats a send whose result is unknown.
    canContinue: (job.state === 'lost' || job.state === 'stopped') && Boolean(job.request) && (job.safe === true || (job.kind === 'goal' && Boolean(job.goal))),
  }));
}

/** Saves a goal's state after each turn and check, so the job page and a restart have what was done. */
export async function saveGoal(ticId: string, jobId: string, goal: GoalState): Promise<void> {
  await patch(ticId, jobId, { goal });
}
