/**
 * Designs on this Mac, under the Codoptic state folder: designs/<id>/ holds design.json (the current design), history.jsonl
 * (every accepted change, one per line, append-only), versions.json with versions/<id>.json snapshots, and assets/.
 *
 * Writing a change appends its history line first and then writes design.json, both atomically. A crash between the two
 * leaves history one step ahead; the next read replays that step onto design.json, so no change is lost or half-written.
 * One lock per design: a queue inside this process, and a lock file for another process. A lock file older than 20 s is
 * from a process that died, and is taken over.
 */
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { stateDir } from '@/lib/speech/paths';
import { diffDesigns } from './diff';
import { applyOps } from './ops';
import { blankBoard, isTemplateKind, newDesign, type TemplateKind } from './template';
import type { Author, ChangeRequest, ChangeResult, Design, DesignOp, HistoryEntry, Version } from './types';

export const DESIGN_ID = /^[a-f0-9]{16}$/;
const VERSION_ID = /^[a-f0-9]{12}$/;
const STALE_LOCK_MS = 20_000;
/** A change this large is kept as a named version first, so an agent’s big rewrite can be taken back by restoring. */
export const LARGE_AGENT_CHANGE = 20;

export class DesignNotFound extends Error {
  constructor() {
    super('There is no such design.');
  }
}

export interface DesignSummary {
  id: string;
  title: string;
  revision: number;
  boards: number;
  updatedAt: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const newId = () => randomBytes(8).toString('hex');

export function designsRoot(): string {
  return path.join(stateDir(), 'designs');
}

export function trashRoot(): string {
  return path.join(stateDir(), 'designs-trash');
}

function dirOf(id: string): string {
  if (!DESIGN_ID.test(id)) throw new DesignNotFound();
  return path.join(designsRoot(), id);
}

const fileOf = (id: string, name: string) => path.join(dirOf(id), name);

// ---- locks -----------------------------------------------------------------------------------------------------------

const queues = new Map<string, Promise<unknown>>();

/** Runs `fn` with the design locked: one at a time in this process, and across processes by a lock file. */
export function withDesignLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const previous = queues.get(id) ?? Promise.resolve();
  const run = previous.then(
    () => withFileLock(id, fn),
    () => withFileLock(id, fn),
  );
  queues.set(
    id,
    run.catch(() => undefined),
  );
  return run;
}

async function withFileLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const lock = fileOf(id, '.lock');
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      const handle = await fs.open(lock, 'wx');
      await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }));
      await handle.close();
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw new DesignNotFound();
      if (code !== 'EEXIST') throw error;
      const stat = await fs.stat(lock).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
        await fs.rm(lock, { force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error('This design is busy. Try again in a moment.');
      await sleep(15 + Math.random() * 20);
    }
  }
  try {
    return await fn();
  } finally {
    await fs.rm(lock, { force: true }).catch(() => undefined);
  }
}

// ---- files -----------------------------------------------------------------------------------------------------------

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function readEntries(id: string): Promise<HistoryEntry[]> {
  let text = '';
  try {
    text = await fs.readFile(fileOf(id, 'history.jsonl'), 'utf8');
  } catch {
    return [];
  }
  const entries: HistoryEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as HistoryEntry;
      if (typeof entry.revision === 'number') entries.push(entry);
    } catch {
      /* a line cut short by a crash is skipped; the next line starts clean */
    }
  }
  return entries.sort((a, b) => a.revision - b.revision);
}

/** Appends one line. A line cut short by a crash is ended first, so it cannot join the new one. */
async function appendEntry(id: string, entry: HistoryEntry): Promise<void> {
  const handle = await fs.open(fileOf(id, 'history.jsonl'), 'a+');
  try {
    const { size } = await handle.stat();
    let prefix = '';
    if (size > 0) {
      const last = Buffer.alloc(1);
      await handle.read(last, 0, 1, size - 1);
      if (last[0] !== 0x0a) prefix = '\n';
    }
    await handle.write(`${prefix}${JSON.stringify(entry)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** The design as last written, with the newest history step replayed onto it if the write was cut short. */
async function loadDesign(id: string): Promise<Design | null> {
  const design = await readJson<Design>(fileOf(id, 'design.json'));
  if (!design) return null;
  const entries = await readEntries(id);
  const last = entries[entries.length - 1];
  if (last && last.revision === design.revision + 1) {
    const replay = applyOps(design, last.ops, { undo: true });
    if (replay.ok) {
      const next: Design = { ...replay.design, revision: last.revision, updatedAt: last.at };
      await writeFileAtomic(fileOf(id, 'design.json'), JSON.stringify(next));
      return next;
    }
  }
  return design;
}

async function saveDesign(id: string, design: Design): Promise<void> {
  await writeFileAtomic(fileOf(id, 'design.json'), JSON.stringify(design));
}

// ---- events ----------------------------------------------------------------------------------------------------------

const buses = new Map<string, EventEmitter>();

function busOf(id: string): EventEmitter {
  let bus = buses.get(id);
  if (!bus) {
    bus = new EventEmitter();
    bus.setMaxListeners(100);
    buses.set(id, bus);
  }
  return bus;
}

/** Calls `fn` for each accepted change to a design, from this process. Returns how to stop listening. */
export function subscribe(id: string, fn: (entry: HistoryEntry) => void): () => void {
  const bus = busOf(id);
  bus.on('change', fn);
  return () => bus.off('change', fn);
}

// ---- reading ---------------------------------------------------------------------------------------------------------

export async function readDesign(id: string): Promise<Design | null> {
  if (!DESIGN_ID.test(id)) return null;
  return withDesignLock(id, () => loadDesign(id)).catch(() => null);
}

export async function readHistory(id: string, since = 0): Promise<HistoryEntry[]> {
  if (!DESIGN_ID.test(id)) return [];
  return withDesignLock(id, async () => (await readEntries(id)).filter((e) => e.revision > since)).catch(() => []);
}

export async function listDesigns(): Promise<DesignSummary[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(designsRoot());
  } catch {
    return [];
  }
  const out: DesignSummary[] = [];
  for (const name of names) {
    if (!DESIGN_ID.test(name)) continue;
    // A version copy made by Versions has a marker file and is kept off the start page.
    if (await fs.stat(path.join(designsRoot(), name, 'variant-of.json')).then(() => true, () => false)) continue;
    const design = await readJson<Design>(path.join(designsRoot(), name, 'design.json'));
    if (design) out.push({ id: design.id, title: design.title, revision: design.revision, boards: design.boards.length, updatedAt: design.updatedAt });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

// ---- creating, duplicating, deleting ---------------------------------------------------------------------------------

/** A new design. A `size` puts one blank board of that size in it, as part of the design itself: not a change, so nothing to take back. */
export async function createDesign(input: { title?: string; kind?: unknown; size?: { label: string; w: number; h: number } }): Promise<Design> {
  const kind: TemplateKind = isTemplateKind(input.kind) ? input.kind : 'empty';
  const title = (input.title ?? '').trim().slice(0, 200) || 'Untitled design';
  const id = newId();
  const design = newDesign(id, title, kind, Date.now());
  if (input.size) design.boards.push(blankBoard(input.size, design.pages[0]?.id ?? 'page-1'));
  await fs.mkdir(path.join(dirOf(id), 'assets'), { recursive: true });
  await saveDesign(id, design);
  return design;
}

export async function duplicateDesign(id: string): Promise<Design> {
  return withDesignLock(id, async () => {
    const source = await loadDesign(id);
    if (!source) throw new DesignNotFound();
    const copy = newId();
    const design: Design = { ...source, id: copy, title: `${source.title} copy`, revision: 0, createdAt: Date.now(), updatedAt: Date.now() };
    await fs.mkdir(path.join(dirOf(copy), 'assets'), { recursive: true });
    await fs.cp(path.join(dirOf(id), 'assets'), path.join(dirOf(copy), 'assets'), { recursive: true }).catch(() => undefined);
    await saveDesign(copy, design);
    return design;
  });
}

/** Moves a design to the trash, where it can be restored. Nothing is deleted for good here. */
export async function trashDesign(id: string): Promise<boolean> {
  return withDesignLock(id, async () => {
    await fs.mkdir(trashRoot(), { recursive: true });
    // The lock is ours and must not travel with the design, or a restored design would look locked.
    await fs.rm(fileOf(id, '.lock'), { force: true });
    try {
      await fs.rename(dirOf(id), path.join(trashRoot(), id));
      // A trashed design's share links end for good. Restoring the design does not revive them. (Dynamic: share/store imports this file.)
      const { endLinksForDesign } = await import('@/lib/share/store');
      endLinksForDesign(id);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }).catch((error) => {
    if (error instanceof DesignNotFound) return false;
    throw error;
  });
}

export async function listTrash(): Promise<DesignSummary[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(trashRoot());
  } catch {
    return [];
  }
  const out: DesignSummary[] = [];
  for (const name of names) {
    if (!DESIGN_ID.test(name)) continue;
    const design = await readJson<Design>(path.join(trashRoot(), name, 'design.json'));
    if (design) out.push({ id: design.id, title: design.title, revision: design.revision, boards: design.boards.length, updatedAt: design.updatedAt });
  }
  return out;
}

export async function restoreFromTrash(id: string): Promise<boolean> {
  if (!DESIGN_ID.test(id)) return false;
  try {
    await fs.rename(path.join(trashRoot(), id), dirOf(id));
    await fs.rm(fileOf(id, '.lock'), { force: true });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// ---- changes ---------------------------------------------------------------------------------------------------------

/** A short sentence for History when a change has no label. */
export function describeOps(ops: DesignOp[]): string {
  if (ops.length === 1) {
    const op = ops[0]!;
    if (op.op === 'text') return 'Changed the words';
    if (op.op === 'style' || op.op === 'attrs') return 'Changed the style';
    if (op.op === 'move') return 'Moved an element';
    if (op.op === 'insert') return 'Added an element';
    if (op.op === 'remove') return 'Removed an element';
    if (op.op.startsWith('board.')) return 'Changed a board';
    return 'Changed the design';
  }
  return `Changed ${ops.length} things`;
}

function notFound(): ChangeResult {
  return { ok: false, why: 'invalid', detail: 'There is no such design.', revision: 0 };
}

/** Writes an accepted change: history first, then the design. Caller holds the lock. */
async function commit(id: string, before: Design, next: Design, applied: DesignOp[], undo: DesignOp[], touched: string[], meta: { by: Author; label: string; merge?: string; requestId: string; undoes?: number; redoes?: number }): Promise<ChangeResult> {
  const revision = before.revision + 1;
  const at = Date.now();
  const entry: HistoryEntry = { revision, at, by: meta.by, label: meta.label, ops: applied, undo, requestId: meta.requestId, touched };
  if (meta.merge) entry.merge = meta.merge;
  if (meta.undoes !== undefined) entry.undoes = meta.undoes;
  if (meta.redoes !== undefined) entry.redoes = meta.redoes;
  await appendEntry(id, entry);
  await saveDesign(id, { ...next, revision, updatedAt: at });
  busOf(id).emit('change', entry);
  return { ok: true, revision, applied };
}

async function snapshotLocked(id: string, design: Design, name: string, by: Author): Promise<Version> {
  const version: Version = { id: randomBytes(6).toString('hex'), name: name.slice(0, 200), revision: design.revision, at: Date.now(), by };
  await writeFileAtomic(path.join(dirOf(id), 'versions', `${version.id}.json`), JSON.stringify(design));
  const list = (await readJson<Version[]>(fileOf(id, 'versions.json'))) ?? [];
  list.push(version);
  await writeFileAtomic(fileOf(id, 'versions.json'), JSON.stringify(list));
  return version;
}

/** Applies a change if it fits. Refuses a stale base only where what it touches has changed since. */
export async function applyChange(id: string, req: ChangeRequest): Promise<ChangeResult> {
  return withDesignLock(id, async (): Promise<ChangeResult> => {
    const design = await loadDesign(id);
    if (!design) return notFound();
    const entries = await readEntries(id);
    const same = entries.find((e) => e.requestId === req.requestId);
    if (same) return { ok: true, revision: same.revision, applied: same.ops };
    if (req.base > design.revision) return { ok: false, why: 'invalid', detail: 'This change was made against a version the design does not have.', revision: design.revision };
    const outcome = applyOps(design, req.ops);
    if (!outcome.ok) return { ok: false, why: outcome.why, detail: outcome.detail, revision: design.revision };
    if (req.base < design.revision) {
      const changed = new Set(entries.filter((e) => e.revision > req.base).flatMap((e) => e.touched ?? []));
      const clash = outcome.touched.filter((t) => changed.has(t));
      if (clash.length) return { ok: false, why: 'stale', revision: design.revision, touched: clash, design };
    }
    if (req.by === 'agent' && outcome.applied.length >= LARGE_AGENT_CHANGE) {
      await snapshotLocked(id, design, `Before the agent’s change: ${req.label ?? describeOps(outcome.applied)}`, 'agent');
    }
    // Named before the change, and only once it is allowed: a refused change leaves no version behind.
    if (req.versionBefore) await snapshotLocked(id, design, req.versionBefore, req.by);
    return commit(id, design, outcome.design, outcome.applied, outcome.undo, outcome.touched, {
      by: req.by,
      label: req.label ?? describeOps(outcome.applied),
      merge: req.merge,
      requestId: req.requestId,
    });
  });
}

/**
 * History as steps. Consecutive changes by one author with the same `merge` key are one step (one drag). An undo or redo
 * marks its step, and is itself a new change in history.
 */
interface Step {
  key?: string;
  by: Author;
  entries: HistoryEntry[];
  lastRev: number;
  undone: boolean;
  touched: Set<string>;
}

function buildSteps(entries: HistoryEntry[]) {
  const steps: Step[] = [];
  const stepOf = new Map<number, Step>();
  const lastAction = new Map<Author, HistoryEntry>();
  for (const e of entries) {
    if (e.undoes !== undefined || e.redoes !== undefined) {
      const target = stepOf.get((e.undoes ?? e.redoes)!);
      if (target) target.undone = e.undoes !== undefined;
      lastAction.set(e.by, e);
      continue;
    }
    const top = steps[steps.length - 1];
    let step: Step;
    if (top && e.merge && top.key === e.merge && top.by === e.by && top.lastRev === e.revision - 1 && !top.undone) {
      step = top;
      step.entries.push(e);
      step.lastRev = e.revision;
    } else {
      step = { key: e.merge, by: e.by, entries: [e], lastRev: e.revision, undone: false, touched: new Set() };
      steps.push(step);
    }
    for (const t of e.touched ?? []) step.touched.add(t);
    stepOf.set(e.revision, step);
    lastAction.set(e.by, e);
  }
  return { steps, stepOf, lastAction };
}

function staleAfter(entries: HistoryEntry[], after: number, touched: Set<string>): string[] {
  const clash = new Set<string>();
  for (const e of entries) if (e.revision > after) for (const t of e.touched ?? []) if (touched.has(t)) clash.add(t);
  return [...clash];
}

/** Takes back the newest step by `who` that is not already undone. Undo is a new change. */
export async function undoStep(id: string, who: Author, requestId: string): Promise<ChangeResult> {
  return withDesignLock(id, async (): Promise<ChangeResult> => {
    const design = await loadDesign(id);
    if (!design) return notFound();
    const entries = await readEntries(id);
    const same = entries.find((e) => e.requestId === requestId);
    if (same) return { ok: true, revision: same.revision, applied: same.ops };
    const { steps } = buildSteps(entries);
    const step = [...steps].reverse().find((s) => s.by === who && !s.undone);
    if (!step) return { ok: false, why: 'invalid', detail: who === 'agent' ? 'The agent has no change left to take back.' : 'There is nothing of yours left to take back.', revision: design.revision };
    const clash = staleAfter(entries, step.lastRev, step.touched);
    if (clash.length) return { ok: false, why: 'stale', revision: design.revision, touched: clash, design };
    const ops = step.entries.slice().reverse().flatMap((e) => e.undo);
    const outcome = applyOps(design, ops, { undo: true });
    if (!outcome.ok) return { ok: false, why: 'stale', revision: design.revision, touched: [], design };
    return commit(id, design, outcome.design, outcome.applied, outcome.undo, outcome.touched, {
      by: who,
      label: `Took back: ${step.entries[step.entries.length - 1]!.label}`,
      requestId,
      undoes: step.lastRev,
    });
  });
}

/** Plays back the step `who` last took back, while nothing else has been done by them since. */
export async function redoStep(id: string, who: Author, requestId: string): Promise<ChangeResult> {
  return withDesignLock(id, async (): Promise<ChangeResult> => {
    const design = await loadDesign(id);
    if (!design) return notFound();
    const entries = await readEntries(id);
    const same = entries.find((e) => e.requestId === requestId);
    if (same) return { ok: true, revision: same.revision, applied: same.ops };
    const { stepOf, lastAction } = buildSteps(entries);
    const last = lastAction.get(who);
    const step = last?.undoes !== undefined ? stepOf.get(last.undoes) : undefined;
    if (!last || last.undoes === undefined || !step || !step.undone) return { ok: false, why: 'invalid', detail: 'There is nothing to play back.', revision: design.revision };
    const clash = staleAfter(entries, last.revision, step.touched);
    if (clash.length) return { ok: false, why: 'stale', revision: design.revision, touched: clash, design };
    const ops = step.entries.flatMap((e) => e.ops);
    const outcome = applyOps(design, ops);
    if (!outcome.ok) return { ok: false, why: outcome.why, detail: outcome.detail, revision: design.revision };
    return commit(id, design, outcome.design, outcome.applied, outcome.undo, outcome.touched, {
      by: who,
      label: `Played back: ${step.entries[step.entries.length - 1]!.label}`,
      requestId,
      redoes: step.lastRev,
    });
  });
}

// ---- versions --------------------------------------------------------------------------------------------------------

export async function listVersions(id: string): Promise<Version[]> {
  if (!DESIGN_ID.test(id)) return [];
  return (await readJson<Version[]>(fileOf(id, 'versions.json'))) ?? [];
}

export async function createVersion(id: string, name: string, by: Author): Promise<Version | null> {
  return withDesignLock(id, async () => {
    const design = await loadDesign(id);
    if (!design) return null;
    return snapshotLocked(id, design, name.trim() || 'Named version', by);
  }).catch(() => null);
}

/** Restores a version as a new change, so the restore itself can be taken back. */
export async function restoreVersion(id: string, versionId: string, requestId: string): Promise<ChangeResult> {
  if (!VERSION_ID.test(versionId)) return { ok: false, why: 'invalid', detail: 'There is no such version.', revision: 0 };
  return withDesignLock(id, async (): Promise<ChangeResult> => {
    const design = await loadDesign(id);
    if (!design) return notFound();
    const entries = await readEntries(id);
    const same = entries.find((e) => e.requestId === requestId);
    if (same) return { ok: true, revision: same.revision, applied: same.ops };
    const target = await readJson<Design>(path.join(dirOf(id), 'versions', `${versionId}.json`));
    const version = ((await readJson<Version[]>(fileOf(id, 'versions.json'))) ?? []).find((v) => v.id === versionId);
    if (!target || !version) return { ok: false, why: 'invalid', detail: 'There is no such version.', revision: design.revision };
    const ops = diffDesigns(design, target);
    if (ops.length === 0) return { ok: true, revision: design.revision, applied: [] };
    const outcome = applyOps(design, ops);
    if (!outcome.ok) return { ok: false, why: outcome.why, detail: outcome.detail, revision: design.revision };
    return commit(id, design, outcome.design, outcome.applied, outcome.undo, outcome.touched, { by: 'person', label: `Restored “${version.name}”`, requestId });
  });
}

// ---- assets ----------------------------------------------------------------------------------------------------------

/**
 * Stores a picture as one change. `ops` are added to that change, so a picture placed on a board (its insert) is one
 * History step with the picture itself. `assetId` lets the caller name the picture before it is sent.
 */
export async function storeAsset(id: string, file: { bytes: Buffer; ext: string; mime: string; name: string; w?: number; h?: number }, extra: { assetId?: string; ops?: DesignOp[] } = {}): Promise<{ assetId: string; asset: Design['assets'][string] } | null> {
  const assetId = extra.assetId ?? randomBytes(6).toString('hex');
  const fileName = `${assetId}.${file.ext}`;
  const target = path.join(dirOf(id), 'assets', fileName);
  try {
    await fs.access(path.join(dirOf(id)));
  } catch {
    return null;
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temp, file.bytes);
  await fs.rename(temp, target);
  const asset = { file: fileName, mime: file.mime, name: file.name.slice(0, 200), ...(file.w ? { w: file.w } : {}), ...(file.h ? { h: file.h } : {}) };
  const current = await readDesign(id);
  if (!current) return null;
  const result = await applyChange(id, { base: current.revision, by: 'person', ops: [{ op: 'asset.put', id: assetId, asset }, ...(extra.ops ?? [])], label: `Added ${file.name}`, requestId: newId() });
  if (!result.ok) {
    await fs.rm(target, { force: true });
    return null;
  }
  return { assetId, asset };
}

export async function readAsset(id: string, assetId: string): Promise<{ bytes: Buffer; mime: string } | null> {
  if (!DESIGN_ID.test(id) || !/^[a-f0-9]{12}$/.test(assetId)) return null;
  const design = await readDesign(id);
  const asset = design?.assets[assetId];
  if (!asset || !/^[a-f0-9]{12}\.[a-z0-9]{2,4}$/.test(asset.file)) return null;
  try {
    return { bytes: await fs.readFile(path.join(dirOf(id), 'assets', asset.file)), mime: asset.mime };
  } catch {
    return null;
  }
}

/** The conversation with the design's assistant, kept in the design's own folder. It is not part of the design: export, a shared link and Duplicate leave it out. */
export interface StoredChat {
  lines: unknown[];
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** Goes up by one on every saved change. A chat saved before revisions existed counts as 0. */
  revision?: number;
  /** The ids of the most recent accepted saves, oldest first (see SAVE_IDS_KEPT). A chat saved before ids existed has none. */
  saveIds?: string[];
}

/** How many accepted save ids are kept. A page that lost the answer to a save finds its save here, by id. */
export const SAVE_IDS_KEPT = 20;

export async function readChat(id: string): Promise<StoredChat | null> {
  if (!(await readDesign(id))) return null;
  const chat = await readJson<StoredChat>(fileOf(id, 'chat.json'));
  return chat ? { ...chat, revision: chat.revision ?? 0, saveIds: chat.saveIds ?? [] } : null;
}

export type ChatWrite =
  | { ok: true; revision: number }
  /** The chat saved is newer than the one the write was based on: nothing was written, and the newer chat is returned. */
  | { ok: false; current: StoredChat & { revision: number; saveIds: string[] } }
  | null;

/** Saves the conversation. A write based on an older revision is refused with the newer chat, so a second browser cannot replace it. Null when the design does not exist. */
export async function writeChat(id: string, chat: Omit<StoredChat, 'revision' | 'saveIds'>, basedOn: number, saveId: string | null = null): Promise<ChatWrite> {
  return withDesignLock<ChatWrite>(id, async (): Promise<ChatWrite> => {
    if (!(await loadDesign(id))) return null;
    const raw = (await readJson<StoredChat>(fileOf(id, 'chat.json'))) ?? { lines: [], history: [] };
    const current = { ...raw, revision: raw.revision ?? 0, saveIds: raw.saveIds ?? [] };
    const saved = current.revision;
    if (saved > basedOn) return { ok: false, current };
    const revision = Math.max(saved, basedOn) + 1;
    const saveIds = saveId ? [...current.saveIds, saveId].slice(-SAVE_IDS_KEPT) : current.saveIds;
    await writeFileAtomic(fileOf(id, 'chat.json'), JSON.stringify({ ...chat, revision, saveIds }));
    return { ok: true, revision };
  }).catch((error: unknown) => {
    if (error instanceof DesignNotFound) return null;
    throw error;
  });
}
