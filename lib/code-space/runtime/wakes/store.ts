import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { redactSecretText } from '@/lib/security/secrets';
import { writeFileAtomic } from '../atomicWrite';
import { withFileLock } from '../fileLock';

/**
 * A conversation that ended its turn to wait, and what wakes it. One per session: a new wait replaces the last. It is on disk,
 * so a wait outlives the server; wakes/dispatcher.ts watches for its event.
 */
const WakeSchema = z.object({
  version: z.literal(1),
  sessionId: z.string(),
  runId: z.string(),
  projectRoot: z.string(),
  projectName: z.string(),
  /** What the agent waits for, in its own words, for the person and for itself when it wakes. */
  reason: z.string(),
  armedAt: z.number(),
  /** The latest it wakes, whatever else it waits for. */
  dueAt: z.number(),
  /** A background command: wakes when it ends, or when its output matches. */
  jobId: z.string().optional(),
  pattern: z.string().optional(),
  /** Output already written when the wait began. */
  jobFrom: z.number().optional(),
  /** A file or folder in the project: wakes when it changes. */
  path: z.string().optional(),
  stamp: z.string().optional(),
  /** Another run: wakes when it ends. */
  forRunId: z.string().optional(),
  /** Waits in a row without a word from the person, and how many of those changed no file. */
  count: z.number(),
  quiet: z.number(),
});
export type Wake = z.infer<typeof WakeSchema>;

/** What a page or a phone is told about a wait. */
export type WakeView = Pick<Wake, 'sessionId' | 'runId' | 'projectName' | 'reason' | 'armedAt' | 'dueAt' | 'jobId' | 'path' | 'forRunId' | 'count' | 'quiet'>;
export const wakeView = ({ sessionId, runId, projectName, reason, armedAt, dueAt, jobId, path: file, forRunId, count, quiet }: Wake): WakeView =>
  ({ sessionId, runId, projectName, reason: redactSecretText(reason), armedAt, dueAt, jobId, path: file, forRunId, count, quiet });

const folder = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_wakes');
const fileFor = (sessionId: string) => path.join(folder(), `${createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}.json`);

async function read(file: string): Promise<Wake | null> {
  try {
    return WakeSchema.parse(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch {
    return null;
  }
}

export async function saveWake(wake: Wake): Promise<void> {
  await fs.mkdir(folder(), { recursive: true, mode: 0o700 });
  await withFileLock(fileFor(wake.sessionId), () => writeFileAtomic(fileFor(wake.sessionId), JSON.stringify(wake), 0o600));
}

export const loadWake = (sessionId: string): Promise<Wake | null> => read(fileFor(sessionId));

export async function listWakes(): Promise<Wake[]> {
  const names = await fs.readdir(folder()).catch(() => [] as string[]);
  return (await Promise.all(names.filter((name) => name.endsWith('.json')).map((name) => read(path.join(folder(), name))))).filter((wake): wake is Wake => wake !== null);
}

/** Takes a wake once. Null when it is gone, or was replaced by a later wait of the same conversation. */
export async function takeWake(sessionId: string, armedAt?: number): Promise<Wake | null> {
  const file = fileFor(sessionId);
  await fs.mkdir(folder(), { recursive: true, mode: 0o700 });
  return withFileLock(file, async () => {
    const wake = await read(file);
    if (!wake || (armedAt !== undefined && wake.armedAt !== armedAt)) return null;
    await fs.rm(file, { force: true });
    return wake;
  });
}
