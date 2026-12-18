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
}

const jobs = new Map<string, BackgroundJob>();

/** Finished jobs are kept this long (and at most this many), so a long session does not hold every job's output forever. */
const FINISHED_JOB_TTL_MS = 60 * 60 * 1000;
const MAX_FINISHED_JOBS = 50;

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
