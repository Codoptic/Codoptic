/**
 * A versions job: its versions, and where each one stands. It is saved beside the design, so a restart keeps every finished
 * version and a stopped job can go on from where it stopped. Nothing in it is a design: the copies are designs of their own.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DESIGN_ID, designsRoot } from '../store';
import { processAlive } from '../../code-space/runtime/fileLock';

/** `same`: the turn finished but changed nothing, so the version is not a version. */
export type VersionStatus = 'waiting' | 'running' | 'done' | 'stopped' | 'failed' | 'same';
export type JobState = 'running' | 'stopped' | 'done' | 'kept';

export interface Version {
  n: number;
  name: string;
  status: VersionStatus;
  /** The design made for this version. It is a copy of the design when the job started. */
  copyId?: string;
  /** Steps the model took, once the version is done. */
  steps?: number;
  /** How long the run took, in milliseconds, once it is done. Used for the time the panel shows. */
  ms?: number;
  /** The reason a run failed, in words. */
  error?: string;
}

export interface VersionsJob {
  id: string;
  designId: string;
  /** Only this board is replaced by Keep; absent means the whole design. */
  boardId?: string;
  /** The design's revision when the job started. A Keep after any other change is refused. */
  baseRevision: number;
  request: string;
  state: JobState;
  createdAt: number;
  versions: Version[];
  /** The version kept, once one is kept. */
  keptN?: number;
  /** The process that is making the versions, while it runs. Another window's job is not taken over while that process lives. */
  pid?: number;
  /** Words for the person when the job paused: a full disk, or a model that did not answer. */
  note?: string;
}

const JOB_FILE = 'versions.job.json';
/** The file a version's copy carries: a design folder with it is a version, so the start page leaves it out. */
export const VERSION_MARKER = 'variant-of.json';
const JOB_ID = /^[a-f0-9]{12}$/;

export function jobFile(designId: string): string {
  if (!DESIGN_ID.test(designId)) throw new Error('There is no such design.');
  return path.join(designsRoot(), designId, JOB_FILE);
}

/** Reads the saved job. A job left running by a restart is marked stopped, so it can go on when asked. */
export async function readJob(designId: string, live = false): Promise<VersionsJob | null> {
  if (!DESIGN_ID.test(designId)) return null;
  const raw = await fs.readFile(jobFile(designId), 'utf8').catch(() => null);
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isJob(parsed)) return null;
  const job = parsed as VersionsJob;
  // A run in progress when the process stopped is not running any more. A run that is live in this process is left as it is.
  if (!live && !ownedElsewhere(job)) {
    for (const v of job.versions) if (v.status === 'running') v.status = 'stopped';
    if (job.state === 'running') job.state = 'stopped';
  }
  return job;
}

/** A job another live process of this Mac is making. It is read as running, and not taken over. */
export function ownedElsewhere(job: VersionsJob): boolean {
  return job.state === 'running' && typeof job.pid === 'number' && job.pid !== process.pid && processAlive(job.pid);
}

export async function writeJob(job: VersionsJob): Promise<void> {
  const file = jobFile(job.designId);
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(job, null, 2));
  await fs.rename(temp, file);
}

function isJob(value: unknown): value is VersionsJob {
  if (!value || typeof value !== 'object') return false;
  const j = value as Partial<VersionsJob>;
  return typeof j.id === 'string' && JOB_ID.test(j.id) && typeof j.designId === 'string' && DESIGN_ID.test(j.designId) && typeof j.baseRevision === 'number' && Array.isArray(j.versions) && typeof j.request === 'string';
}

export function newJobId(): string {
  return randomBytes(6).toString('hex');
}
