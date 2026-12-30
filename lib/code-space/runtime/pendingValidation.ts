import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from './atomicWrite';

/**
 * Pre-validation diff gate state.
 *
 * Motivation vs Logic: the agent's SSE run stream closes when `AgentRuntime.run`
 * returns, so a "pause for the user to confirm the full diff before validation"
 * gate cannot be held in memory across the closed stream. We persist the minimal,
 * non-secret run state needed to (a) revert on cancel and (b) reconstruct a
 * validation context on confirm. Provider credentials are NOT stored — the resume
 * request supplies them again, exactly like the original agent request.
 */
export interface PendingValidationFile {
  path: string;
  beforeContent: string;
  afterContent: string;
  deleted: boolean;
  existedBefore: boolean;
  /** Hunks kept or turned down on their own. Keep and check writes the ones not turned down. */
  hunkStatus?: Record<string, 'accepted' | 'rejected'>;
  /** A file made as bytes: undo removes it only while its bytes still have this SHA-256. */
  sha256?: string;
}

export interface PendingValidationRecord {
  runId: string;
  sessionId: string;
  projectRoot: string;
  projectName: string;
  prompt: string;
  instructionPaths: string[];
  isGit: boolean;
  unifiedDiff: string;
  createdAt: number;
  files: PendingValidationFile[];
  /** The files were proposed and not written: keeping them writes them. Without it they are on disk already. */
  proposed?: boolean;
}

function storePath(): string {
  return process.env.CODE_SPACE_PENDING_VALIDATION_PATH ?? path.join(os.tmpdir(), 'codoptic-pending-validations.json');
}

/**
 * A missing store is empty. Any other read or parse error is thrown, never turned into {}: the next
 * write would then erase every other run's record (audit PA-5).
 */
async function readAll(): Promise<Record<string, PendingValidationRecord>> {
  let raw: string;
  try {
    raw = await fs.readFile(storePath(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  return JSON.parse(raw) as Record<string, PendingValidationRecord>;
}

/** Every read-modify-write runs one at a time, so two runs cannot interleave and lose each other's record. */
let writeQueue: Promise<unknown> = Promise.resolve();

function serialised<T>(task: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(task, task);
  writeQueue = next.catch(() => undefined);
  return next;
}

export async function savePendingValidation(record: PendingValidationRecord): Promise<void> {
  await serialised(async () => {
    const records = await readAll();
    records[record.runId] = record;
    // Owner-only: the store holds full file contents from before and after the run (PA-8).
    await writeFileAtomic(storePath(), JSON.stringify(records, null, 2), 0o600);
  });
}

export async function loadPendingValidation(runId: string): Promise<PendingValidationRecord | null> {
  const records = await readAll();
  return records[runId] ?? null;
}

export async function removePendingValidation(runId: string): Promise<void> {
  await serialised(async () => {
    const records = await readAll();
    if (!records[runId]) return;
    delete records[runId];
    await writeFileAtomic(storePath(), JSON.stringify(records, null, 2), 0o600);
  });
}
