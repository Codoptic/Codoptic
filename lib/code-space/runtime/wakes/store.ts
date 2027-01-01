import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { redactSecretText } from '@/lib/security/secrets';
import { writeFileAtomic } from '../atomicWrite';
import { withFileLock } from '../fileLock';
import { waitLine } from './ciWatch';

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
  /** A commit's or a pull request's checks (a commit id, or a pull request number or link): wakes when they pass, fail, or none start. */
  ci: z.object({ ref: z.string() }).optional(),
  /** What the checks or the address were found to be when the wait woke. Kept on the wait until its wake has started. */
  result: z.object({ outcome: z.enum(['passed', 'failed', 'no_checks']), facts: z.string() }).optional(),
  /** A web address that must show `expect` (for example a version) before the wait ends. Only an address the project or the person named. */
  address: z.object({ url: z.string(), expect: z.string() }).optional(),
  /** Waits in a row without a word from the person, and how many of those changed no file. */
  count: z.number(),
  quiet: z.number(),
});
export type Wake = z.infer<typeof WakeSchema>;

/** What a page or a phone is told about a wait. */
export type WakeView = Pick<Wake, 'sessionId' | 'runId' | 'projectName' | 'reason' | 'armedAt' | 'dueAt' | 'jobId' | 'path' | 'forRunId' | 'count' | 'quiet' | 'ci' | 'address'> & {
  /** One line for a person: what a check or address wait is for, and since when. Absent for other waits. */
  line?: string;
};
export const wakeView = ({ sessionId, runId, projectName, reason, armedAt, dueAt, jobId, path: file, forRunId, count, quiet, ci, address }: Wake): WakeView =>
  ({ sessionId, runId, projectName, reason: redactSecretText(reason), armedAt, dueAt, jobId, path: file, forRunId, count, quiet, ci, address, line: waitLine({ ci, address, armedAt }) });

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

/**
 * Takes a wake once. Null when it is gone, or was replaced by a later wait of the same conversation. With `starting` it stays on
 * disk under another name until `wakeStarted`, so a server that stops before the run has begun still finds it (`takeUnstarted`).
 */
export async function takeWake(sessionId: string, armedAt?: number, starting = false): Promise<Wake | null> {
  const file = fileFor(sessionId);
  await fs.mkdir(folder(), { recursive: true, mode: 0o700 });
  return withFileLock(file, async () => {
    const wake = await read(file);
    if (!wake || (armedAt !== undefined && wake.armedAt !== armedAt)) return null;
    await (starting ? fs.rename(file, `${file}${STARTING}`) : fs.rm(file, { force: true }));
    return wake;
  });
}

const STARTING = '.starting';

/** The taken wake is dealt with: its run began, or its wait was put back. */
export const wakeStarted = (sessionId: string): Promise<void> => fs.rm(`${fileFor(sessionId)}${STARTING}`, { force: true });

/** Wakes that were taken and whose run the server never saw begin. Each is handed over once. */
export async function takeUnstarted(): Promise<Wake[]> {
  const names = (await fs.readdir(folder()).catch(() => [] as string[])).filter((name) => name.endsWith(STARTING));
  const wakes = await Promise.all(names.map(async (name) => {
    const wake = await read(path.join(folder(), name));
    await fs.rm(path.join(folder(), name), { force: true });
    return wake;
  }));
  return wakes.filter((wake): wake is Wake => wake !== null);
}
