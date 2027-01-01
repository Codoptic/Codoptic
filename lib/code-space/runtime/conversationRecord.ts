import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { processShared } from '@/lib/processShared';
import type { LedgerEntry } from './tools/context';
import { planCommit, type ExcludedFile } from './commitSafety';

/**
 * What this conversation has changed, kept on disk so it outlives one run, a restart and a second run in the same chat.
 * Each tool call copies what its ledgers hold here, and git_commit takes a file only when the record vouches for it.
 *
 * Files are compared by git's own blob ids (`git hash-object`, which applies the path's line-ending and LFS filters), so a
 * file with CRLF line endings under core.autocrlf is the same file git sees. "Clean before" is decided at each change: the
 * file matched HEAD just before that change, so a commit made by hand between two edits does not block the second.
 */
export interface RecordedChange {
  /** The blob id of the file as the conversation last left it; null once deleted or when it cannot be read. */
  afterBlob: string | null;
  /** The blob id the file had before the conversation's latest change, so a commit made in between is recognised. */
  priorBlob: string | null;
  deleted: boolean;
  /** Whether the file existed before the conversation first changed it. */
  existedBefore: boolean;
  /** Whether the file matched HEAD just before the conversation's latest change (a file that did not exist counts as clean). */
  cleanBefore: boolean;
  /** Set when someone else wrote the file after the conversation last left it. Cleared only by a commit of the file. */
  outside?: boolean;
}

type ChangeRecord = Map<string, RecordedChange>;

/** Records held in memory, by their file. One copy per process, so a second copy of this module cannot overwrite a newer record. */
const loaded = processShared('conversationRecord.loaded', () => new Map<string, ChangeRecord>());

const RECORD_FOLDER = 'conversation-changes';

function recordFile(root: string, sessionId: string): string {
  const safe = createHash('sha256').update(sessionId).digest('hex').slice(0, 24);
  return projectStatePath(root, RECORD_FOLDER, `${safe}.json`);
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
    // No record yet, or one that cannot be read: nothing is committed from it unknowingly.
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

/** A path as git names it: the real folder of the file, so /var and /private/var are one place. The file itself may be gone. */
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

/** Runs git without blocking the app; resolves with its status and output. */
function gitRun(cwd: string, args: string[], stdin?: string): Promise<{ status: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn('git', args, { cwd });
    const out: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.on('error', () => resolve({ status: 1, stdout: '' }));
    child.on('close', (code) => resolve({ status: code ?? 1, stdout: Buffer.concat(out).toString('utf8') }));
    child.stdin.on('error', () => {});
    child.stdin.end(stdin ?? '');
  });
}

/** The git repository a folder belongs to, or null when it is not in one. */
export async function repositoryOf(dir: string): Promise<string | null> {
  if (!existsSync(dir)) return null;
  const shown = await gitRun(dir, ['rev-parse', '--show-toplevel']);
  return shown.status === 0 ? shown.stdout.trim() || null : null;
}

/** The repository of a file's folder, asked once per folder within one call (a folder may become a repository later). */
function repoOfFile(abs: string, cache: Map<string, string | null>): Promise<string | null> | string | null {
  const dir = path.dirname(abs);
  if (cache.has(dir)) return cache.get(dir) ?? null;
  return repositoryOf(dir).then((repo) => {
    cache.set(dir, repo);
    return repo;
  });
}

/** Git's blob ids for files in one repository, in one git process. A missing file, or one git cannot hash, is null. */
async function diskBlobs(repo: string, rels: string[]): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  const present: string[] = [];
  for (const rel of rels) {
    let isFile = false;
    try {
      isFile = statSync(path.join(repo, rel)).isFile();
    } catch {
      isFile = false;
    }
    if (isFile) present.push(rel);
    else result.set(rel, null);
  }
  if (present.length) {
    const hashed = await gitRun(repo, ['hash-object', '--stdin-paths'], `${present.join('\n')}\n`);
    const ids = hashed.stdout.split('\n').filter(Boolean);
    present.forEach((rel, index) => result.set(rel, hashed.status === 0 && ids.length === present.length ? ids[index]! : null));
  }
  return result;
}

/** The blob ids HEAD holds, by path, in one git process. Empty when there is no commit. */
async function headBlobs(repo: string): Promise<Map<string, string>> {
  const listed = await gitRun(repo, ['ls-tree', '-r', '-z', 'HEAD']);
  const blobs = new Map<string, string>();
  if (listed.status !== 0) return blobs;
  for (const entry of listed.stdout.split('\0')) {
    const match = /^\d+ blob ([0-9a-f]+)\t([\s\S]*)$/.exec(entry);
    if (match) blobs.set(match[2]!, match[1]!);
  }
  return blobs;
}

/** The blob id a text would have at this path, with the path's filters applied, as git would store it. */
async function textBlob(repo: string, rel: string, text: string): Promise<string | null> {
  const hashed = await gitRun(repo, ['hash-object', '--path', rel, '--stdin'], text);
  return hashed.status === 0 ? hashed.stdout.trim() || null : null;
}

/**
 * Copies what one ledger holds into the conversation's record. Called after every tool call, so the record is current when a
 * commit asks. A file's blob id is read from disk after the change, so what is recorded is what git would commit.
 */
export async function noteConversationChanges(root: string, sessionId: string, ledger: ReadonlyMap<string, LedgerEntry>): Promise<void> {
  if (!ledger.size) return;
  const record = load(root, sessionId);
  const byRepo = new Map<string, Array<{ abs: string; rel: string; entry: LedgerEntry }>>();
  const repos = new Map<string, string | null>();
  for (const [key, entry] of ledger) {
    const abs = absoluteKey(root, key);
    const repo = await repoOfFile(abs, repos);
    if (!repo) continue;
    byRepo.set(repo, [...(byRepo.get(repo) ?? []), { abs, rel: path.relative(repo, abs).split(path.sep).join('/'), entry }]);
  }
  let changed = false;
  for (const [repo, items] of byRepo) {
    const disk = await diskBlobs(repo, items.filter((item) => !item.entry.deleted).map((item) => item.rel));
    // Most tool calls change nothing the record does not already hold, so HEAD is read only when something did change.
    const moved = items.some(({ abs, entry }) => {
      const prior = record.get(abs);
      const afterBlob = entry.deleted ? null : (disk.get(path.relative(repo, abs).split(path.sep).join('/')) ?? null);
      return !prior || prior.afterBlob !== afterBlob || prior.deleted !== entry.deleted;
    });
    if (!moved) continue;
    const heads = await headBlobs(repo);
    for (const { abs, rel, entry } of items) {
      const afterBlob = entry.deleted ? null : (disk.get(rel) ?? null);
      const prior = record.get(abs);
      if (!prior) {
        // A file that did not exist before this conversation is clean by definition; otherwise it must match HEAD as it was.
        const cleanBefore = !entry.existedBefore || (await textBlob(repo, rel, entry.beforeContent)) === (heads.get(rel) ?? null);
        record.set(abs, { afterBlob, priorBlob: null, deleted: entry.deleted, existedBefore: entry.existedBefore, cleanBefore });
        changed = true;
      } else if (prior.afterBlob !== afterBlob || prior.deleted !== entry.deleted) {
        // Clean before this change means HEAD held what the conversation last left, so a commit made since then counts.
        const cleanBefore = (heads.get(rel) ?? null) === prior.afterBlob;
        record.set(abs, { ...prior, priorBlob: prior.afterBlob, afterBlob, deleted: entry.deleted, cleanBefore });
        changed = true;
      }
    }
  }
  if (changed) save(root, sessionId, record);
}

/**
 * Before a tool that may write: a recorded file that no longer holds what the conversation left in it was written by someone
 * else (another chat, the person, a process). It is marked, and left out of the next commit until the file is committed.
 */
export async function noteOutsideChanges(root: string, sessionId: string): Promise<void> {
  const record = load(root, sessionId);
  if (!record.size) return;
  const byRepo = new Map<string, Array<{ abs: string; rel: string; entry: RecordedChange }>>();
  const repos = new Map<string, string | null>();
  for (const [abs, entry] of record) {
    const repo = await repoOfFile(abs, repos);
    if (!repo) continue;
    byRepo.set(repo, [...(byRepo.get(repo) ?? []), { abs, rel: path.relative(repo, abs).split(path.sep).join('/'), entry }]);
  }
  let changed = false;
  for (const [repo, items] of byRepo) {
    const disk = await diskBlobs(repo, items.filter((item) => !item.entry.deleted).map((item) => item.rel));
    for (const { abs, rel, entry } of items) {
      if (entry.outside) continue;
      const now = entry.deleted ? (existsSync(path.join(repo, rel)) ? 'present' : null) : (disk.get(rel) ?? null);
      const expected = entry.deleted ? null : entry.afterBlob;
      if (now !== expected) {
        record.set(abs, { ...entry, outside: true });
        changed = true;
      }
    }
  }
  if (changed) save(root, sessionId, record);
}

/** Other conversations' records in this project: the files each holds, read now. */
function readOtherRecords(root: string, sessionId: string): Array<Map<string, RecordedChange>> {
  const own = path.basename(recordFile(root, sessionId));
  const folder = path.dirname(recordFile(root, sessionId));
  let names: string[] = [];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  const others: Array<Map<string, RecordedChange>> = [];
  for (const name of names) {
    if (!name.endsWith('.json') || name === own) continue;
    try {
      const parsed = JSON.parse(readFileSync(path.join(folder, name), 'utf8')) as Record<string, RecordedChange>;
      others.push(new Map(Object.entries(parsed)));
    } catch {
      // A record that cannot be read says nothing about other work.
    }
  }
  return others;
}

/** Why a recorded file may not be committed, or null when it may. */
function reasonToLeaveOut(entry: RecordedChange, blob: string | null, head: string | null, others: Array<Map<string, RecordedChange>>, abs: string): string | null {
  if (entry.outside) return 'someone else changed it after this conversation last wrote it';
  if (entry.deleted) {
    if (blob !== null) return 'it came back after this conversation deleted it';
  } else if (blob === null || blob !== entry.afterBlob) {
    return 'it changed after this conversation wrote it';
  }
  if (entry.existedBefore && !entry.cleanBefore) {
    return 'the person had changed it before this conversation edited it';
  }
  // Another conversation wrote this same text and has not committed it: unsure whose it is, so it is left out of both.
  if (blob !== null && head !== blob && others.some((record) => {
    const theirs = record.get(abs);
    return theirs !== undefined && !theirs.deleted && theirs.afterBlob === blob;
  })) {
    return 'another conversation changed it too';
  }
  return null;
}

export interface RecordedPlan {
  /** Per repository: the files this conversation may commit, relative to that repository. */
  groups: Array<{ repo: string; files: string[] }>;
  /** Changed files this conversation may not commit, with the reason. Absolute paths. */
  leftOut: Array<{ path: string; why: string }>;
  /** Files left out because they look like secrets. */
  excluded: ExcludedFile[];
  error?: string;
}

/**
 * Which changed files this conversation's commit takes. Folders are the project and each added folder, so a folder that is its
 * own repository gets its own commit. A changed file the record does not vouch for is left out, and named with the reason.
 */
export async function planRecordedCommit(root: string, sessionId: string, folders: readonly string[]): Promise<RecordedPlan> {
  const record = load(root, sessionId);
  const others = readOtherRecords(root, sessionId);
  const scopes = [root, ...folders].map(canonical);
  const inScope = (abs: string) => scopes.some((scope) => abs === scope || abs.startsWith(`${scope}${path.sep}`));
  const repos = [...new Set((await Promise.all([root, ...folders].map((dir) => repositoryOf(dir)))).filter((repo): repo is string => Boolean(repo)))];
  const plan: RecordedPlan = { groups: [], leftOut: [], excluded: [] };
  for (const repo of repos) {
    const listed = planCommit(repo);
    if (listed.error) return { ...plan, error: listed.error };
    plan.excluded.push(...listed.excluded.map((item) => ({ ...item, path: path.join(repo, item.path) })).filter((item) => inScope(canonical(item.path))));
    const inRepo = listed.files.filter((file) => inScope(canonical(path.join(repo, file))));
    const disk = await diskBlobs(repo, inRepo);
    const heads = await headBlobs(repo);
    const files: string[] = [];
    for (const file of inRepo) {
      const abs = canonical(path.join(repo, file));
      const entry = record.get(abs);
      const why = entry ? reasonToLeaveOut(entry, disk.get(file) ?? null, heads.get(file) ?? null, others, abs) : 'this conversation did not change it';
      if (why === null) files.push(file);
      else plan.leftOut.push({ path: abs, why });
    }
    if (files.length) plan.groups.push({ repo, files });
  }
  return plan;
}

/** After a commit: the committed text is the file's starting point, so later work on it is the conversation's own. */
export async function noteCommitted(root: string, sessionId: string, repo: string, files: readonly string[]): Promise<void> {
  const record = load(root, sessionId);
  const heads = await headBlobs(repo);
  let changed = false;
  for (const file of files) {
    const abs = canonical(path.join(repo, file));
    const entry = record.get(abs);
    if (!entry) continue;
    const head = heads.get(file) ?? null;
    record.set(abs, { ...entry, existedBefore: head !== null, cleanBefore: head === null || head === entry.afterBlob, priorBlob: null, outside: false });
    changed = true;
  }
  if (changed) save(root, sessionId, record);
}
