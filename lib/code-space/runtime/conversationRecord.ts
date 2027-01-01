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
 * Every tool call (its helpers' too) copies what it changed here, and git_commit takes a file only when the record vouches for it.
 *
 * Files are compared by git's own blob ids (`git hash-object`, which applies the path's line-ending and LFS filters), so a
 * file with CRLF line endings under core.autocrlf is the same file git sees.
 *
 * "Clean" is a state that carries on: the conversation's work started from the text HEAD held (`baseBlob`), and stays clean
 * while HEAD still holds that text or holds the text the conversation last left (a commit made by hand, or by the agent).
 */
export interface RecordedChange {
  /** The blob id of the file as the conversation last left it; null when it is gone. */
  afterBlob: string | null;
  /** Whether the file existed before the conversation first changed it. */
  existedBefore: boolean;
  /** Whether the work started from what HEAD held (a file that did not exist before counts as clean). */
  clean: boolean;
  /** The HEAD blob the work started from, while it is clean. */
  baseBlob: string | null;
  /** Set when the file changed while no call of this conversation was running and it no longer holds what was left. Cleared by a commit. */
  outside?: boolean;
}

type ChangeRecord = Map<string, RecordedChange>;

const RECORD_FOLDER = 'conversation-changes';
/** Records held in memory, by file. One copy per process, so a second copy of this module cannot overwrite a newer record. */
const loaded = processShared('conversationRecord.loaded', () => new Map<string, ChangeRecord>());
/** Updates to one record run one after another, and each reads the record as it is then. Main agent and helpers share it. */
const queues = processShared('conversationRecord.queues', () => new Map<string, Promise<unknown>>());
/** Calls of each conversation running now. While one runs, files may be changing, so "changed by someone else" is not judged. */
const inFlight = processShared('conversationRecord.inFlight', () => new Map<string, number>());

const OUTSIDE_REASON = 'it changed after this conversation last wrote it, by a background command or someone else';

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

/** Runs one update of a conversation's record after the updates already asked for. The task reads the record when it runs. */
function inOrder<T>(root: string, sessionId: string, task: () => Promise<T>): Promise<T> {
  const key = recordFile(root, sessionId);
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  queues.set(key, next.catch(() => {}));
  return next;
}

/** A call of this conversation starts. Returns true when no other call of it is running, so the outside check may judge the files. */
export function beginCall(root: string, sessionId: string): boolean {
  const key = recordFile(root, sessionId);
  const running = inFlight.get(key) ?? 0;
  inFlight.set(key, running + 1);
  return running === 0;
}

/** True when the only call of the conversation running is the one asking (called by a call that has already begun). */
export function soleCall(root: string, sessionId: string): boolean {
  return (inFlight.get(recordFile(root, sessionId)) ?? 0) === 1;
}

/** A call of this conversation ends, however it ended. */
export function endCall(root: string, sessionId: string): void {
  const key = recordFile(root, sessionId);
  const running = (inFlight.get(key) ?? 1) - 1;
  if (running > 0) inFlight.set(key, running);
  else inFlight.delete(key);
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
async function repoOfFile(abs: string, cache: Map<string, string | null>): Promise<string | null> {
  const dir = path.dirname(abs);
  if (!cache.has(dir)) cache.set(dir, await repositoryOf(dir));
  return cache.get(dir) ?? null;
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

/** The record's state after the file now holds `now` and HEAD holds `head`. */
function advance(prior: RecordedChange, now: string | null, head: string | null): RecordedChange {
  const committed = head === prior.afterBlob;
  const clean = committed || (prior.clean && head === prior.baseBlob);
  return { ...prior, afterBlob: now, clean, baseBlob: clean ? head : prior.baseBlob };
}

/**
 * Copies this conversation's changes into its record. Called after every tool call (main agent and helpers alike): the ledger
 * adds files the call wrote, and every file already recorded is brought to what is on disk now, so a file a command put back
 * (or took away) is followed, not left as it was. Files marked outside stay marked until they are committed.
 */
export function noteConversationChanges(root: string, sessionId: string, ledger: ReadonlyMap<string, LedgerEntry>): Promise<void> {
  return inOrder(root, sessionId, async () => {
    const record = load(root, sessionId);
    const written = new Map<string, LedgerEntry>();
    for (const [key, entry] of ledger) written.set(absoluteKey(root, key), entry);
    const repos = new Map<string, string | null>();
    const byRepo = new Map<string, Array<{ abs: string; rel: string }>>();
    const seen = new Set<string>();
    for (const key of [...written.keys(), ...record.keys()]) {
      if (seen.has(key)) continue;
      seen.add(key);
      const repo = await repoOfFile(key, repos);
      if (!repo) continue;
      byRepo.set(repo, [...(byRepo.get(repo) ?? []), { abs: key, rel: path.relative(repo, key).split(path.sep).join('/') }]);
    }
    let changed = false;
    for (const [repo, items] of byRepo) {
      const disk = await diskBlobs(repo, items.map((item) => item.rel));
      const moved = items.some(({ abs, rel }) => {
        const prior = record.get(abs);
        if (!prior) return written.has(abs);
        return !prior.outside && prior.afterBlob !== (disk.get(rel) ?? null);
      });
      if (!moved) continue;
      // Most calls change nothing the record does not already hold, so HEAD is read only when something did change.
      const heads = await headBlobs(repo);
      for (const { abs, rel } of items) {
        const now = disk.get(rel) ?? null;
        const head = heads.get(rel) ?? null;
        const prior = record.get(abs);
        if (!prior) {
          const entry = written.get(abs);
          if (!entry) continue;
          // A file that did not exist before this conversation is clean by definition; otherwise it must match HEAD as it was.
          const clean = !entry.existedBefore || (await textBlob(repo, rel, entry.beforeContent)) === head;
          record.set(abs, { afterBlob: now, existedBefore: entry.existedBefore, clean, baseBlob: clean ? head : null });
          changed = true;
        } else if (!prior.outside && prior.afterBlob !== now) {
          record.set(abs, advance(prior, now, head));
          changed = true;
        }
      }
    }
    if (changed) save(root, sessionId, record);
  });
}

/**
 * Before a call runs, when no other call of the conversation is running: a recorded file that no longer holds what the
 * conversation left in it changed while nothing of the conversation was writing. It is marked, and left out until committed.
 * A changed file that matches HEAD was committed (by the person, in their own terminal) or put back: nothing in it is waiting,
 * so it starts clean, and what the conversation writes next is its own.
 */
export function noteOutsideChanges(root: string, sessionId: string): Promise<void> {
  return inOrder(root, sessionId, async () => {
    const record = load(root, sessionId);
    if (!record.size) return;
    const repos = new Map<string, string | null>();
    const byRepo = new Map<string, Array<{ abs: string; rel: string; entry: RecordedChange }>>();
    for (const [abs, entry] of record) {
      const repo = await repoOfFile(abs, repos);
      if (!repo) continue;
      byRepo.set(repo, [...(byRepo.get(repo) ?? []), { abs, rel: path.relative(repo, abs).split(path.sep).join('/'), entry }]);
    }
    let changed = false;
    for (const [repo, items] of byRepo) {
      const disk = await diskBlobs(repo, items.map((item) => item.rel));
      const moved = items.filter(({ rel, entry }) => entry.outside || (disk.get(rel) ?? null) !== entry.afterBlob);
      if (!moved.length) continue;
      const heads = await headBlobs(repo);
      for (const { abs, rel, entry } of moved) {
        const now = disk.get(rel) ?? null;
        const head = heads.get(rel) ?? null;
        if (now === head) record.set(abs, { afterBlob: now, existedBefore: head !== null, clean: true, baseBlob: head });
        else if (!entry.outside) record.set(abs, { ...entry, outside: true });
        else continue;
        changed = true;
      }
    }
    if (changed) save(root, sessionId, record);
  });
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
  if (entry.outside) return OUTSIDE_REASON;
  if (entry.afterBlob === null) {
    if (blob !== null) return 'it came back after this conversation deleted it';
  } else if (blob !== entry.afterBlob) {
    return OUTSIDE_REASON;
  }
  if (entry.existedBefore && !entry.clean) return 'the person had changed it before this conversation edited it';
  // Another conversation wrote this same text and has not committed it: unsure whose it is, so it is left out of both.
  if (blob !== null && head !== blob && others.some((record) => {
    const theirs = record.get(abs);
    return theirs !== undefined && theirs.afterBlob !== null && theirs.afterBlob === blob;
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

/** After a commit: the committed text is the file's new starting point, so later work on it is the conversation's own. */
export function noteCommitted(root: string, sessionId: string, repo: string, files: readonly string[]): Promise<void> {
  return inOrder(root, sessionId, async () => {
    const record = load(root, sessionId);
    const heads = await headBlobs(repo);
    let changed = false;
    for (const file of files) {
      const abs = canonical(path.join(repo, file));
      const entry = record.get(abs);
      if (!entry) continue;
      const head = heads.get(file) ?? null;
      record.set(abs, { ...entry, existedBefore: head !== null, clean: head === entry.afterBlob, baseBlob: head, outside: false });
      changed = true;
    }
    if (changed) save(root, sessionId, record);
  });
}
