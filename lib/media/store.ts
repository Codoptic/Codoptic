import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Estimate, ImageOp, MediaProvider, OutputFormat, Tier } from './types';

export type JobStatus = 'queued' | 'needs_approval' | 'running' | 'done' | 'failed' | 'refused' | 'cancelled' | 'interrupted';
export type JobOwner = 'code' | 'tic' | 'settings';

export interface JobOutput {
  file: string;
  format: OutputFormat;
  bytes: number;
}

/** Where a finished picture is kept by its owner: a project folder for Code Space, or Tic's folder. Never sent to a phone. */
export type JobDestination =
  | { kind: 'code'; rootPath: string; runId: string; rel: string }
  /** A Tic picture: its chat, whether the chat is private (local only, nothing sent out), the channel the request came from, and the picture it was made again from. */
  | { kind: 'tic'; ticId: string; private?: boolean; via?: string; from?: string };

export interface JobRecord {
  id: string;
  owner: JobOwner;
  op: ImageOp;
  model: string;
  provider: MediaProvider;
  tier: Tier;
  count: number;
  prompt: string;
  size?: string;
  aspect?: string;
  seed?: number;
  format: OutputFormat;
  estimate: Estimate;
  /** What the person approved: a cap in USD, or null for an approved job whose price is unknown. Absent until approved. */
  approval?: { maxUsd: number | null };
  status: JobStatus;
  progress: string;
  /** Reference pictures, as file names in the job folder. Kept with the job so it survives a restart. */
  inputs: string[];
  /** The mask picture, as a file name in the job folder. */
  mask?: string;
  outputs: JobOutput[];
  /** Where the owner keeps the pictures, so a picture made again lands in the same place. */
  destination?: JobDestination;
  /** Set once the picture has been saved where its owner keeps it, so a second save does nothing. */
  delivered?: boolean;
  error?: string;
  /** Set before a paid provider call is sent, so a restart knows a charge may have happened. */
  sentAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Codoptic's picture state: a folder per job under the state folder. Nothing is kept in memory alone. */
export function mediaRoot(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'media');
}

const ID = /^[a-z0-9_-]{1,80}$/i;

export class JobStore {
  constructor(readonly root: string = mediaRoot()) {}

  dir(id: string): string {
    if (!ID.test(id)) throw new Error('Unknown picture job.');
    return path.join(this.root, 'jobs', id);
  }

  async save(job: JobRecord): Promise<void> {
    const dir = this.dir(job.id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'job.json');
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, `${JSON.stringify(job, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, file);
  }

  async load(id: string): Promise<JobRecord | null> {
    try {
      return JSON.parse(await readFile(path.join(this.dir(id), 'job.json'), 'utf8')) as JobRecord;
    } catch {
      return null;
    }
  }

  async list(): Promise<JobRecord[]> {
    const names = await readdir(path.join(this.root, 'jobs')).catch(() => [] as string[]);
    const jobs = await Promise.all(names.filter((n) => ID.test(n)).map((n) => this.load(n)));
    return jobs.filter((j): j is JobRecord => j !== null);
  }
}
