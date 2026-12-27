import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../atomicWrite';
import { withFileLock } from '../fileLock';

/**
 * A pull request Codoptic opened, and what the watcher has already told its conversation. On disk, so a watch outlives
 * a restart of the server.
 */
export const PullRequestRecordSchema = z.object({
  version: z.literal(1),
  url: z.string(),
  owner: z.string(),
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  branch: z.string(),
  projectRoot: z.string(),
  projectName: z.string(),
  /** Who opened it: the conversation and the run that ran create_pull_request. */
  sessionId: z.string(),
  runId: z.string(),
  openedAt: z.number(),
  nextCheckAt: z.number(),
  /** The gap before the next look: 30 seconds after a push, growing to 10 minutes while nothing changes. */
  gapMs: z.number(),
  lastHead: z.string().optional(),
  /** Failing check runs and review threads already told, so each is told once. */
  told: z.array(z.string()),
  /** Wakes sent per failure signature (the check name). */
  tries: z.record(z.string(), z.number()),
  /** Signatures the person has already been alerted about. */
  alerted: z.array(z.string()),
  /** Looks in a row that found the conversation without a model key (the news waits for it). */
  waits: z.number().optional(),
  /** Set when the watch ends: the PR merged or closed, gh is missing or signed out, the conversation is gone, or no key came. */
  stopped: z.enum(['merged', 'closed', 'gh_unavailable', 'gone', 'needs_key']).optional(),
});
export type PullRequestRecord = z.infer<typeof PullRequestRecordSchema>;

const folder = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_pullRequests');
const fileFor = (url: string) => path.join(folder(), `${createHash('sha256').update(url).digest('hex').slice(0, 32)}.json`);

async function read(file: string): Promise<PullRequestRecord | null> {
  try {
    return PullRequestRecordSchema.parse(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch {
    return null;
  }
}

export async function savePullRequestRecord(record: PullRequestRecord): Promise<void> {
  await fs.mkdir(folder(), { recursive: true, mode: 0o700 });
  await withFileLock(fileFor(record.url), () => writeFileAtomic(fileFor(record.url), JSON.stringify(record), 0o600));
}

export const loadPullRequestRecord = (url: string): Promise<PullRequestRecord | null> => read(fileFor(url));

export async function listPullRequestRecords(): Promise<PullRequestRecord[]> {
  const names = await fs.readdir(folder()).catch(() => [] as string[]);
  return (await Promise.all(names.filter((name) => name.endsWith('.json')).map((name) => read(path.join(folder(), name))))).filter(
    (record): record is PullRequestRecord => record !== null,
  );
}
