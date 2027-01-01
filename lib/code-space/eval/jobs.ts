import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStateBase } from '../projectStateDir';

/**
 * C15: a comparison is a job. Its progress is kept on disk, so a closed page or a restart loses nothing: the page reads the job
 * again. A job still marked running when the process starts has no live work behind it, so it is read as stopped.
 */
export interface CompareJob {
  compareId: string;
  item: string;
  state: 'running' | 'done' | 'stopped' | 'failed';
  runsFinished: number;
  runsPlanned: number;
  startedAt: number;
  updatedAt: number;
  /** The result, when the job is done: the same shape the route used to return. */
  result?: unknown;
  error?: string;
}

const dir = () => path.join(projectStateBase(), 'eval-jobs');
const file = (compareId: string) => path.join(dir(), `${compareId}.json`);
const SAFE = /^[A-Za-z0-9_-]{4,80}$/;

/**
 * The writes of one comparison land in the order they were asked for. The route sends progress without waiting for it, then the
 * final record: a progress write that finished after the final one would put a finished comparison back to running.
 */
const inOrder = new Map<string, Promise<void>>();

export function writeJob(job: CompareJob): Promise<void> {
  const previous = inOrder.get(job.compareId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => writeJobNow(job));
  inOrder.set(job.compareId, next);
  void next.catch(() => undefined).then(() => {
    if (inOrder.get(job.compareId) === next) inOrder.delete(job.compareId);
  });
  return next;
}

async function writeJobNow(job: CompareJob): Promise<void> {
  if (!SAFE.test(job.compareId)) throw new Error('Invalid comparison id.');
  await fs.mkdir(dir(), { recursive: true, mode: 0o700 });
  const temp = `${file(job.compareId)}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.writeFile(temp, JSON.stringify(job), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, file(job.compareId));
}

/** Reads a job. A job left running by a process that is gone reads as stopped, and is saved so again. */
export async function readJob(compareId: string, liveIds: ReadonlySet<string>): Promise<CompareJob | null> {
  if (!SAFE.test(compareId)) return null;
  let job: CompareJob;
  try {
    job = JSON.parse(await fs.readFile(file(compareId), 'utf8')) as CompareJob;
  } catch {
    return null;
  }
  if (job.state === 'running' && !liveIds.has(compareId)) {
    job = { ...job, state: 'stopped', error: 'The server stopped before this comparison finished. The runs that finished are kept.', updatedAt: Date.now() };
    await writeJob(job);
  }
  return job;
}
