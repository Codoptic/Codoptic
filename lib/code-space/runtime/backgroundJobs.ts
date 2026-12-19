import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface BackgroundJob {
  jobId: string;
  pid?: number;
  command: string;
  startedAt: number;
  output: string;
  /** Characters ever appended; output keeps only the tail, so readers track position against this. */
  totalChars?: number;
  done: boolean;
  finishedAt?: number;
  /** Still running when the server restarted: its process was not re-attached (audit E2). */
  lost?: boolean;
}

const jobs = new Map<string, BackgroundJob>();

/** Finished jobs are kept this long (and at most this many), so a long session does not hold every job's output forever. */
const FINISHED_JOB_TTL_MS = 60 * 60 * 1000;
const MAX_FINISHED_JOBS = 50;
/** Output kept on disk per job; the live record keeps more. */
const OUTPUT_KEPT_ON_DISK = 8_000;

function jobsFile(): string {
  const base = process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
  return path.join(base, 'jobs', 'background.json');
}

/** Writes the job records. Tests write nothing unless CODOPTIC_STATE_DIR names a temporary folder. */
function persistJobs(): void {
  if (process.env.VITEST && !process.env.CODOPTIC_STATE_DIR) return;
  const records = [...jobs.values()].map((job) => ({ ...job, output: job.output.slice(-OUTPUT_KEPT_ON_DISK) }));
  const file = jobsFile();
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
  let records: BackgroundJob[] = [];
  try {
    records = JSON.parse(readFileSync(jobsFile(), 'utf8')) as BackgroundJob[];
  } catch {
    return [];
  }
  if (!Array.isArray(records)) return [];
  for (const record of records) {
    if (typeof record.jobId !== 'string' || jobs.has(record.jobId)) continue;
    const job: BackgroundJob = { ...record };
    if (!job.done) {
      job.done = true;
      job.lost = true;
      job.finishedAt = job.finishedAt ?? Date.now();
      job.output = `${job.output}\n[lost: the server restarted while this job was running. Its process was not re-attached; run it again if its result matters.]\n`;
    }
    jobs.set(job.jobId, job);
  }
  persistJobs();
  return [...jobs.values()];
}

function pruneFinishedJobs(now = Date.now()): void {
  const finished = [...jobs.values()].filter((job) => job.done).sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
  const expired = finished.filter((job) => now - (job.finishedAt ?? now) > FINISHED_JOB_TTL_MS);
  const overflow = finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_JOBS));
  for (const job of new Set([...expired, ...overflow])) jobs.delete(job.jobId);
}

/** Test hook. */
export function resetBackgroundJobs(): void {
  jobs.clear();
}

export function startBackgroundJob(command: string, pid?: number): BackgroundJob {
  const job: BackgroundJob = {
    jobId: `job:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
    pid,
    command,
    startedAt: Date.now(),
    output: '',
    done: false,
  };
  pruneFinishedJobs();
  jobs.set(job.jobId, job);
  persistJobs();
  return job;
}

export function appendJobOutput(jobId: string, chunk: string): BackgroundJob | undefined {
  const job = jobs.get(jobId);
  if (!job) return undefined;
  job.totalChars = (job.totalChars ?? job.output.length) + chunk.length;
  job.output = `${job.output}${chunk}`.slice(-64_000);
  return job;
}

export function completeJob(jobId: string): BackgroundJob | undefined {
  const job = jobs.get(jobId);
  if (!job) return undefined;
  job.done = true;
  job.finishedAt = Date.now();
  persistJobs();
  return job;
}

export function matchNotifyPattern(output: string, pattern?: string): boolean {
  if (!pattern) return false;
  try {
    return new RegExp(pattern, 'm').test(output);
  } catch {
    return output.includes(pattern);
  }
}

export function getBackgroundJob(jobId: string): BackgroundJob | undefined {
  return jobs.get(jobId);
}
