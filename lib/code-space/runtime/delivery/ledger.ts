import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { writeFileAtomic } from '../atomicWrite';
import { withFileLock } from '../fileLock';

/**
 * One line per issue start, kept on disk so a restart knows what already started. The record is written before a run is
 * launched, so a restart between seeing an issue and starting its run finds it and does not start it again.
 */
export const LIFECYCLE = ['starting', 'working', 'ready', 'pr_open', 'merged', 'healthy', 'broken', 'failed', 'interrupted', 'skipped', 'closed'] as const;
export type Lifecycle = (typeof LIFECYCLE)[number];

/** A run that is still going. A label added again only starts a new one once the last one has ended. */
export const RUN_LIVE: ReadonlySet<Lifecycle> = new Set(['starting', 'working']);

export const LedgerEntrySchema = z.object({
  key: z.string(),
  issue: z.number(),
  title: z.string().max(300),
  url: z.string(),
  state: z.enum(LIFECYCLE),
  /** Why it waits, or how it ended, in words for the person. */
  reason: z.string().max(400),
  runId: z.string().optional(),
  branch: z.string().optional(),
  /** The run copy's folder, so a later look can read what the run changed. */
  copyPath: z.string().optional(),
  /** The commit the copy began from: the change is what the branch holds after it. */
  baseSha: z.string().optional(),
  /** The conversation the run was started in; the pull request watch wakes it. */
  sessionId: z.string().optional(),
  /** issue: a run for an issue. repair: a fix or revert of main. break: main broke from someone else's commit, waiting for a person. */
  kind: z.enum(['issue', 'repair', 'break']).optional(),
  /** For a break or repair: the check, the last commit where it passed, and the first where it failed. */
  brokenCheck: z.string().optional(),
  brokenLastGood: z.string().optional(),
  brokenFirstBad: z.string().optional(),
  /** The repair run started for this break, once one has been started from the page. */
  fixKey: z.string().optional(),
  /** Whether the breaking commit is this Codoptic merge. Only then is a repair started by itself. */
  culpritOurs: z.boolean().optional(),
  prUrl: z.string().optional(),
  prNumber: z.number().optional(),
  mergedSha: z.string().optional(),
  /** The commit before the merge: a check already failing there was not caused by the merge. */
  parentSha: z.string().optional(),
  startedAt: z.number(),
  updatedAt: z.number(),
  /** The main-branch watch ends here (it is set at the merge). */
  watchUntil: z.number().optional(),
});
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;

const FileSchema = z.object({ version: z.literal(1), entries: z.array(LedgerEntrySchema) });
export const ledgerFile = (projectRoot: string): string => projectStatePath(projectRoot, 'delivery-issues.json');

async function readAll(projectRoot: string): Promise<LedgerEntry[]> {
  try {
    const parsed = FileSchema.safeParse(JSON.parse(await fs.readFile(ledgerFile(projectRoot), 'utf8')));
    return parsed.success ? parsed.data.entries : [];
  } catch {
    return [];
  }
}

export const listLedger = (projectRoot: string): Promise<LedgerEntry[]> => readAll(projectRoot);

/** Changes one entry (or adds it) under the file lock. Returns the entry as saved. */
export async function updateLedger(projectRoot: string, key: string, change: (current: LedgerEntry | undefined) => LedgerEntry): Promise<LedgerEntry> {
  const file = ledgerFile(projectRoot);
  return withFileLock(file, async () => {
    const entries = await readAll(projectRoot);
    const index = entries.findIndex((entry) => entry.key === key);
    const saved = change(index >= 0 ? entries[index] : undefined);
    if (index >= 0) entries[index] = saved;
    else entries.push(saved);
    await fs.mkdir(projectStatePath(projectRoot), { recursive: true, mode: 0o700 });
    await writeFileAtomic(file, JSON.stringify({ version: 1, entries }), 0o600);
    return saved;
  });
}

/**
 * Adds a start only if no start for this key exists. Returns false when one does, so two looks at once cannot start two runs.
 * Also refuses while a run for the same issue is still going.
 */
export async function claimStart(projectRoot: string, entry: LedgerEntry, options: { sameIssueCheck?: boolean; replaceFailed?: boolean } = {}): Promise<{ ok: true } | { ok: false; why: string }> {
  return withFileLock(ledgerFile(projectRoot), async () => {
    let entries = await readAll(projectRoot);
    const same = entries.find((existing) => existing.key === entry.key);
    // A person may start a failed repair again from the page; the failed record is replaced, nothing else is.
    if (same && !(options.replaceFailed && same.state === 'failed')) return { ok: false as const, why: 'already started' };
    if (same) entries = entries.filter((existing) => existing.key !== entry.key);
    // A repair of main may come while an earlier run for the same issue is still going: each break has its own record.
    if (options.sameIssueCheck !== false && entries.some((existing) => existing.issue === entry.issue && RUN_LIVE.has(existing.state))) return { ok: false as const, why: 'an earlier run for this issue is still going' };
    entries.push(entry);
    await fs.mkdir(projectStatePath(projectRoot), { recursive: true, mode: 0o700 });
    await writeFileAtomic(ledgerFile(projectRoot), JSON.stringify({ version: 1, entries }), 0o600);
    return { ok: true as const };
  });
}
