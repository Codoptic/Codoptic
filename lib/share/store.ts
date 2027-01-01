/**
 * Shared links for designs, kept in the Codoptic state folder: share/links.json (0600) holds one record per link with a hash of
 * its key, never the key; share/<id>/snapshot.json (0600, in a 0700 folder) holds the finished copy the link shows; share/<id>/comments.json
 * holds what visitors wrote. Nothing here is in the design, and no agent tool reads this folder.
 *
 * Every refusal of a link (wrong id, wrong key, ended, expired, design gone) is the same `null` from openLink, so a visitor
 * learns nothing from which one it was.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { designsRoot, DESIGN_ID } from '@/lib/codesign/store';
import { stateDir } from '@/lib/speech/paths';
import type { ShareSnapshot } from './snapshot';
import type { ListedText } from './hiddenText';
import { COMMENT_MAX_COMMENTS, type Comment } from './comments';

export const LINK_ID = /^[A-Za-z0-9_-]{43}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const DAY = 24 * 60 * 60 * 1000;
export const EXPIRY_DAYS: Record<ExpiryChoice, number | null> = { '7d': 7, '30d': 30, never: null };
export type ExpiryChoice = '7d' | '30d' | 'never';

export interface LinkRecord {
  id: string;
  designId: string;
  title: string;
  createdAt: number;
  /** Null for a link that never ends. */
  expiresAt: number | null;
  /** The design revision the shared copy was made from. */
  revision: number;
  snapshotAt: number;
  boards: number;
  /** The design's board ids the link was made from, so an update rebuilds the same boards. Never sent to a visitor. */
  chosen: string[];
  /** The shared ids of the boards in the copy (b1, b2 ...), so a comment is checked without reading the copy. */
  boardIds: string[];
  keyHash: string;
  /** The key itself, kept only in this 0600 store so the owner can copy the link again. Never in a list answer or a log. */
  key: string | null;
  endedAt: number | null;
  lastViewAt: number | null;
  views: number;
  /** The owner has closed comments on this link. Reading the copy still works. Unset on records made before this. */
  commentsOff?: boolean;
  /** The keys of texts the owner chose to keep in this link's copy (Keep it). Kept across Update; a text that changed is dropped. */
  kept?: string[];
  /** What the copy left out when it was last made or updated. The panel shows it, and Update compares with it. */
  left?: LeftOut;
}

/** The texts the last check left out, kept or could not check, as the panel lists them. Texts are the owner's own, in the private store. */
export interface LeftOut {
  removed: ListedText[];
  notChecked: ListedText[];
  notOnShow: ListedText[];
}

export const NO_LEFT_OUT: LeftOut = { removed: [], notChecked: [], notOnShow: [] };

/** What the panel may show: the record without the key hash. */
export type LinkView = Omit<LinkRecord, 'keyHash' | 'key'> & {
  canCopy: boolean;
  /** Open now: not ended and not past its expiry. Decided here, with the server's clock. */
  open: boolean;
};

const root = () => path.join(stateDir(), 'share');
const folderOf = (id: string) => path.join(root(), id);
const linksFile = () => path.join(root(), 'links.json');
const sha = (text: string) => createHash('sha256').update(text).digest();

/** Makes the share folder at 0700, also when it already exists with looser rights. */
function ensureRoot(): void {
  mkdirSync(root(), { recursive: true, mode: 0o700 });
  chmodSync(root(), 0o700);
}

function writePrivate(file: string, text: string): void {
  ensureRoot();
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

/** Whether the first read since the server started has swept the share folder. */
let swept = false;

/** The link records. The first read since the server started first removes what a crash left behind (see sweepOrphanLinks). */
function readRecords(): Record<string, LinkRecord> {
  if (!swept) {
    swept = true;
    try {
      sweepOrphanLinks();
    } catch {
      // A sweep that fails leaves the files as they are; the links still work.
    }
  }
  return readRawRecords();
}

function readRawRecords(): Record<string, LinkRecord> {
  return knownRecords() ?? {};
}

/** The records, or undefined when the file is missing or cannot be read: then nothing is known, which is not the same as no links. */
function knownRecords(): Record<string, LinkRecord> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(linksFile(), 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, LinkRecord>) : undefined;
  } catch {
    return undefined;
  }
}

function writeRecords(records: Record<string, LinkRecord>): void {
  // A damaged list is set aside, never written over: it may still hold the keys of links people have.
  if (existsSync(linksFile()) && !knownRecords()) renameSync(linksFile(), `${linksFile()}.damaged-${Date.now()}`);
  writePrivate(linksFile(), JSON.stringify(records));
}

/** One queue per link: an Update or a Keep it on a link runs after the one before it, so none reads a list another is changing. */
const linkQueues = new Map<string, Promise<unknown>>();

/** Runs `fn` when the link's earlier work is done. Another link is not held up. */
export function withLinkLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const previous = linkQueues.get(id) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.catch(() => undefined);
  linkQueues.set(id, tail);
  void tail.then(() => {
    if (linkQueues.get(id) === tail) linkQueues.delete(id);
  });
  return run;
}

/** A link folder or temp file this code made and left behind: older than this, and with no record, it is removed. */
const ORPHAN_AGE_MS = 10 * 60 * 1000;
const LINK_FOLDER_NAME = /^[A-Za-z0-9_-]{43}$/;
const TEMP_FILE_NAME = /^links\.json\.\d+\.tmp$/;

/**
 * Removes what a kill left behind: a link folder with no record (a kill between the copy and links.json), and a links.json temp
 * file (a kill during a write). Only names this code makes, and only when older than 10 minutes, so a copy being made is never
 * touched. A symbolic link is never followed: it is left as it is. Returns how many were removed.
 */
export function sweepOrphanLinks(now = Date.now()): number {
  let names: string[];
  try {
    names = readdirSync(root());
  } catch {
    return 0;
  }
  // With no readable list every folder looks like an orphan, so none is removed.
  const records = knownRecords();
  let removed = 0;
  for (const name of names) {
    const target = path.join(root(), name);
    let info;
    try {
      info = lstatSync(target);
    } catch {
      continue;
    }
    if (info.isSymbolicLink() || now - info.mtimeMs < ORPHAN_AGE_MS) continue;
    if (info.isFile() && TEMP_FILE_NAME.test(name)) {
      rmSync(target, { force: true });
      removed += 1;
    } else if (info.isDirectory() && records && LINK_FOLDER_NAME.test(name) && !Object.prototype.hasOwnProperty.call(records, name)) {
      rmSync(target, { recursive: true, force: true });
      removed += 1;
    }
  }
  return removed;
}

/** A design's own file is the proof it still exists. A design moved to the trash has none here, so its links stop. */
export function designExists(designId: string): boolean {
  return DESIGN_ID.test(designId) && existsSync(path.join(designsRoot(), designId, 'design.json'));
}

const expiryAt = (expiry: ExpiryChoice, now: number) => {
  const days = EXPIRY_DAYS[expiry];
  return days === null ? null : now + days * DAY;
};

/** Raised when a link is asked for a design that is not on this Mac (trashed or deleted). */
export class DesignGone extends Error {
  constructor() {
    super('That design is not here.');
    this.name = 'DesignGone';
  }
}

/**
 * Makes a link only while its design is on this Mac. A design in the trash (or gone) gets no link: its copy would come back
 * with the design when it is restored. Throws DesignGone instead.
 */
export function createLinkForLiveDesign(input: Parameters<typeof createLink>[0]): { record: LinkRecord; key: string } {
  if (!designExists(input.designId)) throw new DesignGone();
  return createLink(input);
}

/** Makes a link. The key is returned once, here; only its hash is kept. */
export function createLink(input: { designId: string; snapshot: ShareSnapshot; expiry: ExpiryChoice; chosen?: string[]; kept?: string[]; left?: LeftOut; now?: number }): { record: LinkRecord; key: string } {
  flushViews();
  const now = input.now ?? Date.now();
  const id = randomBytes(32).toString('base64url');
  const key = randomBytes(32).toString('base64url');
  writeSnapshot(id, input.snapshot);
  const record: LinkRecord = {
    id,
    designId: input.designId,
    title: input.snapshot.title,
    createdAt: now,
    expiresAt: expiryAt(input.expiry, now),
    revision: input.snapshot.revision,
    snapshotAt: now,
    boards: input.snapshot.boards.length,
    chosen: [...(input.chosen ?? [])],
    boardIds: input.snapshot.boards.map((board) => board.id),
    kept: [...(input.kept ?? [])],
    left: input.left ?? NO_LEFT_OUT,
    keyHash: sha(key).toString('hex'),
    key,
    endedAt: null,
    lastViewAt: null,
    views: 0,
  };
  writeRecords({ ...readRecords(), [id]: record });
  return { record, key };
}

function writeSnapshot(id: string, snapshot: ShareSnapshot): void {
  if (!LINK_ID.test(id)) throw new Error('That link id is not valid.');
  mkdirSync(folderOf(id), { recursive: true, mode: 0o700 });
  chmodSync(folderOf(id), 0o700);
  writePrivate(path.join(folderOf(id), 'snapshot.json'), JSON.stringify(snapshot));
}

/** Replaces the copy a link shows, with the same id and key, so the link the person sent still works. */
export function updateLink(id: string, snapshot: ShareSnapshot, now = Date.now(), check: { kept: string[]; left: LeftOut } = { kept: [], left: NO_LEFT_OUT }): LinkView | null {
  flushViews();
  const records = readRecords();
  const record = records[id];
  // An expired or ended link writes nothing: the check is made here, at the write, so a link that ended during the copy is refused.
  if (!record || !isOpen(record, now) || !LINK_ID.test(id)) return null;
  writeSnapshot(id, snapshot);
  records[id] = { ...record, revision: snapshot.revision, snapshotAt: now, title: snapshot.title, boards: snapshot.boards.length, boardIds: snapshot.boards.map((board) => board.id), kept: [...check.kept], left: check.left };
  writeRecords(records);
  return publicView(records[id]);
}

/**
 * Copies being read right now, by link. A copy read from an open file survives the folder's deletion, so Stop closes each
 * reader as well: the visitor gets no more bytes and the connection closes.
 */
const openReaders = new Map<string, Set<() => void>>();

/** Registers a reader of a link's copy. Returns the call that unregisters it once the reader is done. */
export function trackReader(id: string, close: () => void): () => void {
  const readers = openReaders.get(id) ?? new Set<() => void>();
  readers.add(close);
  openReaders.set(id, readers);
  return () => {
    const left = openReaders.get(id);
    if (!left) return;
    left.delete(close);
    if (left.size === 0) openReaders.delete(id);
  };
}

/** How many copies of a link are being read now (for tests and the panel). */
export function readersOf(id: string): number {
  return openReaders.get(id)?.size ?? 0;
}

/** Ends a link at once: its copy and its comments are removed, and the record stays so the panel can say it ended. */
export function endLink(id: string, now = Date.now()): boolean {
  flushViews();
  const records = readRecords();
  const record = records[id];
  if (!record || !LINK_ID.test(id)) return false;
  const readers = [...(openReaders.get(id) ?? [])];
  openReaders.delete(id);
  for (const close of readers) close();
  rmSync(folderOf(id), { recursive: true, force: true });
  commentCache.delete(id);
  records[id] = { ...record, endedAt: record.endedAt ?? now };
  writeRecords(records);
  return true;
}

/** Ends every open link of one design. Used when the design itself is deleted. */
export function endLinksForDesign(designId: string, now = Date.now()): number {
  return Object.values(readRecords())
    .filter((record) => record.designId === designId && record.endedAt === null)
    .map((record) => endLink(record.id, now))
    .filter(Boolean).length;
}

/** Opens or closes comments on a link. Closed comments are refused at once; the copy and the comments already there stay. */
export function setCommentsOff(id: string, off: boolean): boolean {
  if (!LINK_ID.test(id)) return false;
  const records = readRecords();
  const record = records[id];
  if (!record || record.endedAt !== null) return false;
  records[id] = { ...record, commentsOff: off };
  writeRecords(records);
  return true;
}

/** Ends every open link. Used when remote access is turned off. */
export function endAllLinks(now = Date.now()): number {
  return Object.values(readRecords())
    .filter((record) => record.endedAt === null)
    .map((record) => endLink(record.id, now))
    .filter(Boolean).length;
}

/** The one rule for whether a link is open: not ended, and not past its expiry. Every path that reads or writes a copy uses it. */
export const isOpen = (record: Pick<LinkRecord, 'endedAt' | 'expiresAt'>, now: number) => record.endedAt === null && (record.expiresAt === null || now < record.expiresAt);

function publicView(record: LinkRecord): LinkView {
  const { keyHash: _hidden, key, ...rest } = record;
  void _hidden;
  const open = isOpen(record, Date.now());
  return { ...rest, canCopy: Boolean(key) && open, open };
}

/** The key of an open link, for "Copy link". Only the owner's approved request reaches this (route POST). */
export function revealKey(designId: string, id: string, now = Date.now()): string | null {
  const record = LINK_ID.test(id) ? readRecords()[id] : undefined;
  if (!record || record.designId !== designId || !record.key || !isOpen(record, now)) return null;
  return record.key;
}

/** An expired link's copy is removed at the end of its time. Its comments stay until the person deletes the link. */
export function removeExpiredCopies(now = Date.now()): number {
  let removed = 0;
  for (const record of Object.values(readRecords())) {
    if (record.endedAt !== null || record.expiresAt === null || now < record.expiresAt) continue;
    const file = path.join(folderOf(record.id), 'snapshot.json');
    if (existsSync(file)) {
      rmSync(file, { force: true });
      removed += 1;
    }
  }
  return removed;
}

/** The links of one design, newest first, without their keys. */
export function listLinks(designId: string): LinkView[] {
  flushViews();
  removeExpiredCopies();
  return Object.values(readRecords())
    .filter((record) => record.designId === designId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(publicView);
}

/**
 * The link's shared copy, if the id and key are right and the link is open. Every other case returns null: a wrong id, a wrong
 * key, an ended or expired link, or a design that is gone. The key is compared by hash, in constant time.
 */
export function openLink(id: string, key: string, now = Date.now()): { snapshotFile: string; record: LinkRecord; bytes: number; boardIds: string[] } | null {
  const known = LINK_ID.test(id) && KEY.test(key);
  const records = readRecords();
  const record = known ? records[id] : undefined;
  if (record && record.endedAt === null && record.expiresAt !== null && now >= record.expiresAt) removeExpiredCopies(now);
  // Compared even when there is no such link, so a missing id takes the same time as a wrong key.
  const expected = record && /^[0-9a-f]{64}$/.test(record.keyHash) ? Buffer.from(record.keyHash, 'hex') : Buffer.alloc(32);
  const given = sha(known ? key : '');
  const keyOk = timingSafeEqual(given, expected) && Boolean(record);
  if (!keyOk || !record || !isOpen(record, now) || !designExists(record.designId)) return null;
  const snapshotFile = path.join(folderOf(id), 'snapshot.json');
  if (!existsSync(snapshotFile)) return null;
  return { snapshotFile, record, bytes: statSync(snapshotFile).size, boardIds: record.boardIds ?? [] };
}

/** Counts one view, for the panel's "last view". */
/** Views are counted in memory and written with the next flush (at most every 5 s), so a request never rewrites links.json. */
const pendingViews = new Map<string, { views: number; lastViewAt: number }>();
let flushTimer: NodeJS.Timeout | null = null;

export function recordView(id: string, now = Date.now()): void {
  if (!LINK_ID.test(id)) return;
  const pending = pendingViews.get(id) ?? { views: 0, lastViewAt: now };
  pending.views += 1;
  pending.lastViewAt = now;
  pendingViews.set(id, pending);
  if (!flushTimer) {
    flushTimer = setTimeout(() => flushViews(), 5_000);
    flushTimer.unref();
  }
}

/** Writes the counted views into the records. Called by the timer and before any change to the records. */
export function flushViews(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingViews.size === 0) return;
  const records = readRecords();
  for (const [id, pending] of pendingViews) {
    const record = records[id];
    if (record) records[id] = { ...record, views: record.views + pending.views, lastViewAt: pending.lastViewAt };
  }
  pendingViews.clear();
  writeRecords(records);
}

export function readSnapshotFile(file: string): string {
  return readFileSync(file, 'utf8');
}

/**
 * Visitors' comments, one JSON line each in the link's own comments.jsonl (0600). A comment is appended, never rewritten; the
 * references already stored are kept in memory after the first read, so a request does not read the whole file again.
 */
const commentCache = new Map<string, { refs: Set<string>; count: number; list: Comment[] }>();
const commentsFile = (id: string) => path.join(folderOf(id), 'comments.jsonl');

/** The link's comments, read from its file once and then kept in memory (appends and deletes keep them in step). */
function cacheOf(id: string): { refs: Set<string>; count: number; list: Comment[] } {
  const known = commentCache.get(id);
  if (known) return known;
  const list: Comment[] = [];
  const file = commentsFile(id);
  if (LINK_ID.test(id) && existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        list.push(JSON.parse(line) as Comment);
      } catch {
        // A torn line is skipped, never shown.
      }
    }
  }
  const fresh = { refs: new Set(list.map((c) => c.ref).filter((r): r is string => Boolean(r))), count: list.length, list };
  commentCache.set(id, fresh);
  return fresh;
}

/** A copy of the link's comments, oldest first. */
export function readComments(id: string): Comment[] {
  if (!LINK_ID.test(id)) return [];
  return cacheOf(id).list.slice();
}

/** Whether a comment with this reference is already stored. */
export function hasCommentRef(id: string, ref: string): boolean {
  return cacheOf(id).refs.has(ref);
}

/** Deletes one visitor's comment, by the owner. Returns false when there is no such comment on this link. */
export function deleteComment(id: string, commentId: string): boolean {
  if (!LINK_ID.test(id) || !/^[0-9a-f]{16}$/.test(commentId)) return false;
  const known = cacheOf(id);
  const kept = known.list.filter((c) => c.id !== commentId);
  if (kept.length === known.list.length) return false;
  writePrivate(commentsFile(id), kept.map((c) => JSON.stringify(c)).join('\n') + (kept.length ? '\n' : ''));
  commentCache.delete(id);
  return true;
}

/** The comments waiting on open links, by design: how many, and the newest one's time. Read for Needs you. */
export function commentsByDesign(now = Date.now()): Array<{ designId: string; title: string; count: number; at: number }> {
  const byDesign = new Map<string, { designId: string; title: string; count: number; at: number }>();
  for (const record of Object.values(readRecords())) {
    if (!isOpen(record, now)) continue;
    const list = readComments(record.id);
    if (list.length === 0) continue;
    const row = byDesign.get(record.designId) ?? { designId: record.designId, title: record.title, count: 0, at: 0 };
    row.count += list.length;
    row.at = Math.max(row.at, ...list.map((c) => c.at));
    byDesign.set(record.designId, row);
  }
  return [...byDesign.values()];
}

/** The comments of a link for the owner: no reference (the dedupe key is the visitor page's business). */
export function ownerComments(id: string): Array<Omit<Comment, 'ref'>> {
  return readComments(id).map(({ ref: _ref, ...rest }) => {
    void _ref;
    return rest;
  });
}

/**
 * Adds one comment. At the cap (1,000 on a link) nothing is written and false is returned: the owner makes room by deleting.
 * Refusing instead of trimming keeps every request free of a rewrite of the file.
 */
export function appendComment(id: string, comment: Comment): boolean {
  return storeComment(id, comment) === 'ok';
}

/** Adds one comment and says what happened: stored, at the cap, or the link is no longer open. */
export function storeComment(id: string, comment: Comment): 'ok' | 'full' | 'ended' | 'closed' {
  if (!LINK_ID.test(id)) throw new Error('That link id is not valid.');
  // A comment that finishes arriving after Stop, expiry or the design's trash is refused. Nothing is written, and the folder is
  // not made again: a comment must never bring back a link's folder.
  const record = readRecords()[id];
  if (!record || !isOpen(record, Date.now()) || !designExists(record.designId) || !existsSync(folderOf(id))) return 'ended';
  // Comments closed by the owner are refused the same way: nothing is written. (A distinct answer for the visitor is Piece A's serve.ts.)
  if (record.commentsOff) return 'closed';
  const known = cacheOf(id);
  if (known.count >= COMMENT_MAX_COMMENTS) return 'full';
  appendFileSync(commentsFile(id), JSON.stringify(comment) + '\n', { mode: 0o600 });
  known.count += 1;
  known.list.push(comment);
  if (comment.ref) known.refs.add(comment.ref);
  return 'ok';
}

/** Test helper and the gateway's guard: the folder a link's files live in. */
export function linkFolder(id: string): string {
  return folderOf(id);
}

export { root as shareRoot };
