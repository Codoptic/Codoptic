import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { safeTest } from './safeRegex';
import { processStarted, trackProcessGroup } from './processGroups';
import { appendJobLog, readJobLogTail, removeJobLog } from './backgroundJobLog';
import { getRunAbortSignal } from './runAbortRegistry';
import { processShared } from '@/lib/processShared';
import { redactSecretText } from '@/lib/security/secrets';
import { EventEmitter } from 'node:events';

export interface BackgroundJob {
  jobId: string;
  pid?: number;
  /** When that process started, as the system reports it. A process id alone may since belong to another program. */
  pidStarted?: string;
  /** The server process that started the job. Several servers can share one state folder. */
  serverPid?: number;
  /** When that server process started, as ps reports it: a pid alone may since belong to another program. */
  serverStarted?: string;
  command: string;
  /** The run that started the job; a job is listed and stopped by its own run only. */
  runId?: string;
  startedAt: number;
  output: string;
  /** Characters ever appended; output keeps only the tail, so readers track position against this. */
  totalChars?: number;
  done: boolean;
  finishedAt?: number;
  exitCode?: number | null;
  /** Ended by the person, the agent or the end of its run. */
  stopped?: boolean;
  /** Still running when the server restarted: its process was not re-attached (audit E2). */
  lost?: boolean;
  /** The model has been told this job was lost, so the report is not repeated on every later run. */
  lostReported?: boolean;
}

const jobs = processShared('backgroundJobs.jobs', () => new Map<string, BackgroundJob>());
/** Fires with a job's id when its output grows or it finishes, so a reader can wait instead of polling. */
const jobEvents = processShared('backgroundJobs.events', () => new EventEmitter().setMaxListeners(0));

/** Why a job's control was ended when the person did it from the task list, so the agent does not start it again. */
export const STOPPED_BY_PERSON = 'stopped by the person';

/** What stops a running job. Shared with the jobs, so a wait that outlives its run can still end or hand over what it left. */
export const jobControllers = processShared('backgroundJobs.controllers', () => new Map<string, { runId: string; controller: AbortController }>());

/** Told when a job writes something or ends. */
export function onJobEvent(jobId: string, listener: () => void): () => void {
  jobEvents.on(jobId, listener);
  return () => void jobEvents.off(jobId, listener);
}

/** One job changes hands and the run's other jobs stay with it: a monitor keeps the command it watches when its run ends. */
export function adoptJob(jobId: string, toRunId: string): void {
  const job = jobs.get(jobId);
  if (job) job.runId = toRunId;
  const control = jobControllers.get(jobId);
  if (control) control.runId = toRunId;
}

/** A conversation goes on in a new run: the jobs it left running are that run's now. */
export function adoptJobs(fromRunId: string, toRunId: string): void {
  for (const job of jobs.values()) if (job.runId === fromRunId) job.runId = toRunId;
  for (const entry of jobControllers.values()) if (entry.runId === fromRunId) entry.runId = toRunId;
}

/** Stops every background job a run started. Returns how many. */
export function stopJobsOf(runId: string): number {
  let stopped = 0;
  for (const entry of jobControllers.values()) {
    if (entry.runId !== runId || entry.controller.signal.aborted) continue;
    entry.controller.abort();
    stopped += 1;
  }
  return stopped;
}

/** Finished jobs are kept this long (and at most this many), so a long session does not hold every job's output forever. */
const FINISHED_JOB_TTL_MS = 60 * 60 * 1000;
const MAX_FINISHED_JOBS = 50;
/** Output kept on disk per job; the live record keeps more. */
const OUTPUT_KEPT_ON_DISK = 8_000;
/** How much of a lost job's output the model is shown: its tail, which is where the job had got to. */
const LOST_OUTPUT_CHARS = 2_000;

function jobsFile(): string {
  const base = process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
  return path.join(base, 'jobs', 'background.json');
}

function readJobRecords(): BackgroundJob[] {
  try {
    const records = JSON.parse(readFileSync(jobsFile(), 'utf8')) as BackgroundJob[];
    return Array.isArray(records) ? records.filter((record) => typeof record?.jobId === 'string') : [];
  } catch {
    return [];
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const PS_OPTIONS = { env: { ...process.env, LC_ALL: 'C' }, timeout: 2_000 };

/**
 * True when a server that is still running started this job, so it is not ours to keep, mark or stop. A pid the dead server had
 * may now belong to another program (the system reuses pids), so a record that names the server's start time counts only for
 * that same process.
 */
function ownedByAnotherServer(record: BackgroundJob): boolean {
  if (record.serverPid === undefined || record.serverPid === process.pid || !isAlive(record.serverPid)) return false;
  if (record.serverStarted === undefined || process.platform === 'win32') return true;
  return processStarted(record.serverPid) === record.serverStarted;
}

/** Untracks a job's process group once the job has finished, so shutdown leaves finished work alone. */
const groupUntrack = new Map<string, () => void>();

/** Records the process a job runs in, so a later server can stop it if this one dies first. */
export function recordJobProcess(jobId: string, pid: number): void {
  const job = jobs.get(jobId);
  if (!job) return;
  job.pid = pid;
  groupUntrack.get(jobId)?.();
  groupUntrack.set(jobId, trackProcessGroup(pid));
  persistJobs();
  if (process.platform === 'win32') return;
  execFile('ps', ['-o', 'lstart=', '-p', String(pid)], PS_OPTIONS, (error, stdout) => {
    if (error || job.done || !stdout.trim()) return;
    job.pidStarted = stdout.trim();
    persistJobs();
  });
}

/** Stops the process group a dead server left behind. Only when the process is provably the one that was recorded. */
function stopLeftoverProcess(job: BackgroundJob): boolean {
  if (process.platform === 'win32' || !job.pid || !job.pidStarted) return false;
  const pid = job.pid;
  const isSame = () => {
    try {
      return String(execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { ...PS_OPTIONS, stdio: ['ignore', 'pipe', 'ignore'] })).trim() === job.pidStarted;
    } catch {
      return false;
    }
  };
  if (!isSame()) return false;
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    return false;
  }
  setTimeout(() => {
    if (!isSame()) return;
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }, 3_000).unref();
  return true;
}

/** Writes the job records. Tests write nothing unless CODOPTIC_STATE_DIR names a temporary folder. */
function persistJobs(): void {
  if (process.env.VITEST && !process.env.CODOPTIC_STATE_DIR) return;
  const file = jobsFile();
  const records = [
    ...readJobRecords().filter((record) => !jobs.has(record.jobId) && ownedByAnotherServer(record)),
    ...[...jobs.values()].map((job) => ({ ...job, output: job.output.slice(-OUTPUT_KEPT_ON_DISK) })),
  ];
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(records), { mode: 0o600 });
  renameSync(temp, file);
}

/**
 * Restores job records a previous server process wrote. A job that had finished keeps its output. A job still running
 * has no process to re-attach to, so it is marked lost and its output says so, and the agent sees that (audit E2).
 */
export function restoreBackgroundJobs(): BackgroundJob[] {
  for (const record of readJobRecords()) {
    if (jobs.has(record.jobId) || ownedByAnotherServer(record)) continue;
    const job: BackgroundJob = { ...record };
    // The saved log holds more of the output than the record kept, so the start of a long job is restored too.
    job.output = readJobLogTail(job.jobId, 64_000) ?? job.output;
    if (!job.done) {
      job.done = true;
      job.lost = true;
      job.finishedAt = job.finishedAt ?? Date.now();
      const stopped = stopLeftoverProcess(job);
      job.output = `${job.output}\n[lost: the server restarted while this job was running. Its process was ${stopped ? 'stopped' : 'not re-attached'}; run it again if its result matters.]\n`;
    }
    jobs.set(job.jobId, job);
  }
  persistJobs();
  return [...jobs.values()];
}

/** A finished job whose run is still going is kept: that run may be waiting on an answer, and then reads the job's output. */
function runIsLive(runId: string | undefined): boolean {
  if (!runId) return false;
  const signal = getRunAbortSignal(runId);
  return signal !== undefined && !signal.aborted;
}

function pruneFinishedJobs(now = Date.now()): void {
  const finished = [...jobs.values()].filter((job) => job.done && !runIsLive(job.runId)).sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
  const expired = finished.filter((job) => now - (job.finishedAt ?? now) > FINISHED_JOB_TTL_MS);
  const overflow = finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_JOBS));
  for (const job of new Set([...expired, ...overflow])) {
    jobs.delete(job.jobId);
    removeJobLog(job.jobId);
  }
}

/** Test hook. */
export function resetBackgroundJobs(): void {
  jobs.clear();
}

let ownStart: string | null | undefined;
/** When this server process started, read once. */
function ownServerStarted(): string | undefined {
  if (process.platform === 'win32') return undefined;
  ownStart ??= processStarted(process.pid);
  return ownStart ?? undefined;
}

export function startBackgroundJob(command: string, pid?: number, runId?: string): BackgroundJob {
  const job: BackgroundJob = {
    jobId: `job:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
    pid,
    command,
    runId,
    serverPid: process.pid,
    serverStarted: ownServerStarted(),
    startedAt: Date.now(),
    output: '',
    done: false,
  };
  pruneFinishedJobs();
  jobs.set(job.jobId, job);
  persistJobs();
  return job;
}

/** Output is saved this often while it arrives, so a server that stops mid-job keeps the output up to near that point. */
const OUTPUT_SAVE_EVERY_MS = 5_000;
let outputSaveTimer: ReturnType<typeof setTimeout> | undefined;
let lastOutputSaveAt = 0;

function saveOutputSoon(): void {
  if (Date.now() - lastOutputSaveAt >= OUTPUT_SAVE_EVERY_MS) {
    lastOutputSaveAt = Date.now();
    persistJobs();
    return;
  }
  if (outputSaveTimer) return;
  outputSaveTimer = setTimeout(() => {
    outputSaveTimer = undefined;
    lastOutputSaveAt = Date.now();
    persistJobs();
  }, OUTPUT_SAVE_EVERY_MS);
  outputSaveTimer.unref?.();
}

export function appendJobOutput(jobId: string, chunk: string): BackgroundJob | undefined {
  const job = jobs.get(jobId);
  if (!job) return undefined;
  job.totalChars = (job.totalChars ?? job.output.length) + chunk.length;
  job.output = `${job.output}${chunk}`.slice(-64_000);
  appendJobLog(jobId, chunk);
  saveOutputSoon();
  jobEvents.emit(jobId);
  return job;
}

export function completeJob(jobId: string, end: { exitCode?: number | null; stopped?: boolean } = {}): BackgroundJob | undefined {
  const job = jobs.get(jobId);
  if (!job) return undefined;
  Object.assign(job, end);
  job.done = true;
  job.finishedAt = Date.now();
  // The group stays tracked: the job's shell may end while children it started keep running, and shutdown must still stop them.
  // A group with no members left is dropped at the next shutdown.
  groupUntrack.delete(jobId);
  persistJobs();
  jobEvents.emit(jobId);
  return job;
}

/**
 * What a restarted server tells the model about the jobs it lost: each command, and the output saved before the restart.
 * Each lost job is reported once. Null when there is nothing new to report.
 */
export function takeLostJobsReport(): string | null {
  const lost = [...jobs.values()].filter((job) => job.lost && !job.lostReported);
  if (!lost.length) return null;
  for (const job of lost) job.lostReported = true;
  persistJobs();
  const items = lost.map((job) => {
    const tail = redactSecretText(job.output).slice(-LOST_OUTPUT_CHARS).trim();
    return `- ${redactSecretText(job.command)}\n${tail ? `Output saved before the restart:\n${tail}` : 'No output was saved before the restart.'}`;
  });
  return `These background jobs were running when the server stopped. Their processes were not re-attached, so they are lost and may have finished or failed without a record. Check what they did before you rely on them, and start them again if their result matters:\n${items.join('\n')}`;
}

export function matchNotifyPattern(output: string, pattern?: string): boolean {
  if (!pattern) return false;
  return safeTest(pattern, 'm', output);
}

export function getBackgroundJob(jobId: string): BackgroundJob | undefined {
  return jobs.get(jobId);
}

/** The jobs one run started, newest first. */
export function backgroundJobsOfRun(runId: string): BackgroundJob[] {
  return [...jobs.values()].filter((job) => job.runId === runId).sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * Resolves when the job gets output past `sinceChars`, finishes, or `timeoutMs` passes, whichever is first. A job that
 * already has such output (or is done) resolves at once, so no output is missed between two reads.
 */
export function waitForJob(jobId: string, sinceChars: number, timeoutMs: number, signal?: AbortSignal): Promise<'output' | 'done' | 'timeout' | 'stopped' | 'gone'> {
  const job = jobs.get(jobId);
  // Not kept any more (pruned after its run ended): said so, rather than passed off as a job that finished with output.
  if (!job) return Promise.resolve('gone');
  if (job.done) return Promise.resolve('done');
  if ((job.totalChars ?? job.output.length) > sinceChars) return Promise.resolve('output');
  if (signal?.aborted) return Promise.resolve('stopped');
  return new Promise((resolve) => {
    const settle = (outcome: 'output' | 'done' | 'timeout' | 'stopped' | 'gone') => {
      clearTimeout(timer);
      jobEvents.off(jobId, onEvent);
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onEvent = () => {
      const current = jobs.get(jobId);
      if (!current) settle('gone');
      else if (current.done) settle('done');
      else if ((current.totalChars ?? current.output.length) > sinceChars) settle('output');
    };
    const onAbort = () => settle('stopped');
    const timer = setTimeout(() => settle('timeout'), timeoutMs);
    jobEvents.on(jobId, onEvent);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
