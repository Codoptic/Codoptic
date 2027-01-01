import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import type { LedgerEntry } from './tools/context';
import { planCommit, type ExcludedFile } from './commitSafety';

/**
 * What this conversation has changed, kept on disk so it outlives one run, a restart and a second run in the same chat.
 * A run's ledger lives only while the run does, and a helper has a ledger of its own, so git_commit could not tell the
 * conversation's files from another conversation's in the same folder. Each tool call copies what its ledgers hold here.
 *
 * Every file is kept with digests, not text: the digest of what the conversation last wrote, and of the file as it stood
 * before the conversation first changed it (against HEAD). A file is committed only when it still holds what the
 * conversation wrote and it was clean before the conversation touched it. Anything else is left out and named.
 */
export interface RecordedChange {
  /** Digest of the file's text after the conversation's last change; null once deleted. */
  afterDigest: string | null;
  deleted: boolean;
  /** Whether the file existed before the conversation first changed it. */
  existedBefore: boolean;
  /** Digest of the file before that first change, or null when it did not exist. */
  beforeDigest: string | null;
}

type ChangeRecord = Map<string, RecordedChange>;

/** Records held in memory, by their file. Written through on every change, so a restart reads the same content. */
const loaded = new Map<string, ChangeRecord>();

const sha = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

function recordFile(root: string, sessionId: string): string {
  const safe = sha(sessionId).slice(0, 24);
  return projectStatePath(root, 'conversation-changes', `${safe}.json`);
}

function load(root: string, sessionId: string): ChangeRecord {
  const file = recordFile(root, sessionId);
  const known = loaded.get(file);
  if (known) return known;
  const record: ChangeRecord = new Map();
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, RecordedChange>;
    for (const [key, value] of Object.entries(parsed)) record.set(key, value);
  } catch {
    // No record yet, or one that cannot be read: the conversation starts with none, so nothing is committed from it unknowingly.
  }
  loaded.set(file, record);
  return record;
}

function save(root: string, sessionId: string, record: ChangeRecord): void {
  const file = recordFile(root, sessionId);
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(Object.fromEntries(record), null, 2), 'utf8');
  renameSync(temp, file);
}

/** Forgets the copies held in memory, so the next read comes from disk. Used after a restart, and by tests. */
export function forgetConversationRecords(): void {
  loaded.clear();
}

/**
 * A path as git names it: the real folder of the file, so /var and /private/var are one place. The file itself may be gone.
 */
export function canonical(abs: string): string {
  try {
    return path.join(realpathSync(path.dirname(abs)), path.basename(abs));
  } catch {
    return path.resolve(abs);
  }
}

/** A ledger key is project-relative, or an absolute path for a file in an added folder. */
export function absoluteKey(root: string, key: string): string {
  return canonical(path.isAbsolute(key) ? key : path.join(root, key));
}

/**
 * Copies what one ledger holds into the conversation's record. Called after every tool call, so the record is current
 * when a commit asks. The first look at a file keeps its state from before the conversation changed it.
 */
export function noteConversationChanges(root: string, sessionId: string, ledger: ReadonlyMap<string, LedgerEntry>): void {
  if (!ledger.size) return;
  const record = load(root, sessionId);
  let changed = false;
  for (const [key, entry] of ledger) {
    const abs = absoluteKey(root, key);
    const afterDigest = entry.deleted ? null : entry.sha256 ?? sha(entry.afterContent);
    const prior = record.get(abs);
    if (!prior) {
      record.set(abs, {
        afterDigest,
        deleted: entry.deleted,
        existedBefore: entry.existedBefore,
        beforeDigest: entry.existedBefore ? sha(entry.beforeContent) : null,
      });
      changed = true;
    } else if (prior.afterDigest !== afterDigest || prior.deleted !== entry.deleted) {
      record.set(abs, { ...prior, afterDigest, deleted: entry.deleted });
      changed = true;
    }
  }
  if (changed) save(root, sessionId, record);
}

/** The digest of a file's committed text in its repository; null when the file is not committed. */
export function committedDigest(repo: string, relative: string): string | null {
  const shown = spawnSync('git', ['show', `HEAD:${relative}`], { cwd: repo, maxBuffer: 64 * 1024 * 1024 });
  return shown.status === 0 ? sha(shown.stdout) : null;
}

function diskDigest(abs: string): string | null {
  try {
    return sha(readFileSync(abs));
  } catch {
    return null;
  }
}

/** Whether this conversation may commit a changed file: it still holds what the conversation wrote, and was clean before. */
function mayCommit(entry: RecordedChange, abs: string, repo: string, relative: string): boolean {
  if (entry.deleted) {
    if (existsSync(abs)) return false;
  } else if (diskDigest(abs) !== entry.afterDigest) {
    return false;
  }
  return !entry.existedBefore || entry.beforeDigest === committedDigest(repo, relative);
}

/** The git repository a folder belongs to, or null when it is not in one. */
export function repositoryOf(dir: string): string | null {
  const shown = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' });
  return shown.status === 0 ? shown.stdout.trim() || null : null;
}

export interface RecordedPlan {
  /** Per repository: the files this conversation may commit, relative to that repository. */
  groups: Array<{ repo: string; files: string[] }>;
  /** Changed files the conversation may not commit, as absolute paths: not its own, or changed since it wrote them. */
  leftOut: string[];
  /** Files left out because they look like secrets. */
  excluded: ExcludedFile[];
  error?: string;
}

/**
 * Which changed files this conversation's commit takes. Folders are the project and each added folder, so a folder that is
 * its own repository gets its own commit. A changed file the record does not vouch for is left out, and named; nothing asks.
 */
export function planRecordedCommit(root: string, sessionId: string, folders: readonly string[]): RecordedPlan {
  const record = load(root, sessionId);
  const scopes = [root, ...folders].map(canonical);
  const inScope = (abs: string) => scopes.some((scope) => abs === scope || abs.startsWith(`${scope}${path.sep}`));
  const repos = [...new Set([root, ...folders].map((dir) => repositoryOf(dir)).filter((repo): repo is string => Boolean(repo)))];
  const plan: RecordedPlan = { groups: [], leftOut: [], excluded: [] };
  for (const repo of repos) {
    const listed = planCommit(repo);
    if (listed.error) return { ...plan, error: listed.error };
    plan.excluded.push(...listed.excluded.map((item) => ({ ...item, path: path.join(repo, item.path) })).filter((item) => inScope(canonical(item.path))));
    const files: string[] = [];
    for (const file of listed.files) {
      const abs = canonical(path.join(repo, file));
      // A change outside the project (a sub-folder's repository has more in it) is not this conversation's to name.
      if (!inScope(abs)) continue;
      const entry = record.get(abs);
      if (entry && mayCommit(entry, abs, repo, file)) files.push(file);
      else plan.leftOut.push(abs);
    }
    if (files.length) plan.groups.push({ repo, files });
  }
  return plan;
}

/** After a commit: the committed text is now the file's starting point, so later work on it is the conversation's own. */
export function noteCommitted(root: string, sessionId: string, repo: string, files: readonly string[]): void {
  const record = load(root, sessionId);
  let changed = false;
  for (const file of files) {
    const abs = canonical(path.join(repo, file));
    const entry = record.get(abs);
    if (!entry) continue;
    const head = committedDigest(repo, file);
    record.set(abs, { ...entry, beforeDigest: head, existedBefore: head !== null });
    changed = true;
  }
  if (changed) save(root, sessionId, record);
}
