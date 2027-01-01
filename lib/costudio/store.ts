/**
 * Films on this Mac, under CODOPTIC_STATE_DIR/costudio. Each film is one folder: project.json (the current film), history.jsonl
 * (every change, append-only), stacks.json (undo and redo, kept apart for the person and the agent), requests.json (request ids
 * already applied, so a repeated send changes nothing), versions/ (named copies) and assets/ (files named by their hash).
 *
 * Every change to a film runs under one lock: a queue in this process and a lock file for another process. A change sent with
 * an old revision is refused with the film as it is now, so two editors never overwrite each other.
 */
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { stateDir } from '@/lib/speech/paths';
import { apply, parseOps } from './ops';
import { checkAsset, type AssetKind } from './assets';
import { posterFile, startPicture } from './poster';
import { cachedSpoken, lineVoiceOf, voiceOnThisMac, voiceToSpeak } from './voice';
import type { Spoken } from './timeline';
import { LIMITS, type Format, type Op, type Project } from './types';

export const PROJECT_ID = /^[a-f0-9]{16}$/;
const HASH = /^[a-f0-9]{64}$/;
const VERSION_ID = /^[a-f0-9]{12}$/;
const STALE_LOCK_MS = 20_000;
const KEEP_STACK = 100;
const KEEP_REQUESTS = 200;

export type Who = 'person' | 'agent';
export type ChangeOutcome =
  | { ok: true; project: Project; changed: string[]; replayed: boolean }
  | { ok: false; why: 'stale' | 'invalid' | 'gone' | 'busy'; error: string; project?: Project };

export interface ProjectSummary {
  id: string;
  title: string;
  idea: string;
  shots: number;
  rev: number;
  updatedAt: number;
  /** The planned length: each shot as long as it is set to, before the spoken lines are made. */
  seconds: number;
  /** The asset (hash) of the still that stands for the film, or null when no shot has a picture yet. */
  poster: string | null;
  formats: Format[];
}

export interface VersionInfo {
  id: string;
  name: string;
  at: number;
}

export interface ChangeEvent {
  type: 'change';
  projectId: string;
  rev: number;
  by: Who;
  changed: string[];
  /** The request that caused the change, so the window that sent it can ignore its own echo. */
  requestId: string;
}

interface Entry {
  forward: Op[];
  inverse: Op[];
  rev: number;
}
interface Stacks {
  person: { undo: Entry[]; redo: Entry[] };
  agent: { undo: Entry[]; redo: Entry[] };
}

const bus = new EventEmitter();
bus.setMaxListeners(0);
const queues = new Map<string, Promise<unknown>>();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const newId = (bytes: number) => randomBytes(bytes).toString('hex');

export function costudioRoot(): string {
  return path.join(stateDir(), 'costudio');
}
const projectsRoot = () => path.join(costudioRoot(), 'projects');
const trashRoot = () => path.join(costudioRoot(), 'trash');
const dirOf = (id: string) => (PROJECT_ID.test(id) ? path.join(projectsRoot(), id) : path.join(projectsRoot(), '__none__'));
const fileOf = (id: string, name: string) => path.join(dirOf(id), name);
/** The chat file of a film. It sits in the film's folder, so trash and restore carry it. */
export const chatFileOf = (id: string) => fileOf(id, 'chat.json');

/** Calls `listener` after every change to the film, so a screen can show it at once. Returns the way to stop listening. */
export function onProjectChange(id: string, listener: (event: ChangeEvent) => void): () => void {
  const name = `film:${id}`;
  bus.on(name, listener);
  return () => bus.off(name, listener);
}

function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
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
  await fs.mkdir(dirOf(id), { recursive: true });
  for (;;) {
    try {
      const handle = await fs.open(lock, 'wx');
      await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }));
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const stat = await fs.stat(lock).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
        await fs.rm(lock, { force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error('This film is busy. Try again in a moment.');
      await sleep(15 + Math.random() * 20);
    }
  }
  try {
    return await fn();
  } finally {
    await fs.rm(lock, { force: true }).catch(() => undefined);
  }
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, 0o600);
}

/** Binary files are written the same way as text: a temporary file, flushed, then renamed over the name. */
async function writeBytesAtomic(target: string, bytes: Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${newId(4)}.tmp`;
  try {
    const handle = await fs.open(temp, 'w', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function appendHistory(id: string, line: Record<string, unknown>): Promise<void> {
  await fs.mkdir(dirOf(id), { recursive: true });
  await fs.appendFile(fileOf(id, 'history.jsonl'), `${JSON.stringify(line)}\n`, { mode: 0o600 });
}

const emptyStacks = (): Stacks => ({ person: { undo: [], redo: [] }, agent: { undo: [], redo: [] } });

async function readStacks(id: string): Promise<Stacks> {
  return (await readJson<Stacks>(fileOf(id, 'stacks.json'))) ?? emptyStacks();
}

async function readRequests(id: string): Promise<Record<string, number>> {
  return (await readJson<Record<string, number>>(fileOf(id, 'requests.json'))) ?? {};
}

export async function readProject(id: string): Promise<Project | null> {
  if (!PROJECT_ID.test(id)) return null;
  return readJson<Project>(fileOf(id, 'project.json'));
}

function defaultProject(id: string, idea: string, extra: { title?: string; purpose?: string; audience?: string; formats?: Format[]; targetSeconds?: number }): Project {
  const now = Date.now();
  const title = (extra.title ?? '').trim() || idea.slice(0, 40).trim();
  return {
    id,
    title,
    idea,
    purpose: extra.purpose ?? '',
    audience: extra.audience ?? '',
    formats: extra.formats?.length ? extra.formats : ['16:9'],
    ...(extra.targetSeconds ? { targetSeconds: extra.targetSeconds } : {}),
    look: '',
    brand: { ink: '#111111', paper: '#ffffff', accent: '#c2410c', font: 'Inter' },
    references: [],
    shots: [],
    voice: { on: true, engine: 'mac', name: '', rate: 170 },
    music: { asset: null, title: '', level: 0.3 },
    captions: { on: true, style: 'plain' },
    budgetCents: 0,
    rev: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/** Starts a film from one sentence. Nothing is spent. */
export async function createProject(input: { idea: string; title?: string; purpose?: string; audience?: string; formats?: Format[]; targetSeconds?: number }): Promise<Project> {
  const idea = (input.idea ?? '').trim();
  if (!idea) throw new Error('Say what the film is about first.');
  if (idea.length > 2000) throw new Error('The idea is longer than 2,000 characters. Shorten it to the main point.');
  const id = newId(8);
  const project = defaultProject(id, idea, input);
  await writeJson(fileOf(id, 'project.json'), project);
  return project;
}

export async function listProjects(): Promise<ProjectSummary[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(projectsRoot());
  } catch {
    return [];
  }
  const out: ProjectSummary[] = [];
  for (const name of names) {
    const p = await readProject(name);
    if (!p) continue;
    const summary = summaryOf(p);
    // A clip's frame is made once, then kept in the film's pictures, so the card shows it like any still.
    const start = startPicture(p);
    if (start && start.take.kind === 'clip') summary.poster = await posterPictureOf(p).catch(() => null);
    out.push(summary);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Applies one list of changes. A repeated request id changes nothing. A revision that is not the film's now is refused. */
export async function changeProject(id: string, req: { rev: number; requestId: string; by: Who; ops: unknown }): Promise<ChangeOutcome> {
  if (!PROJECT_ID.test(id)) return { ok: false, why: 'gone', error: 'There is no such film.' };
  if (!Number.isInteger(req.rev) || req.rev < 0 || !req.requestId || req.requestId.length > 100) {
    return { ok: false, why: 'invalid', error: 'The change is missing its revision or request id.' };
  }
  return withLock(id, async () => {
    const current = await readProject(id);
    if (!current) return { ok: false, why: 'gone', error: 'There is no such film.' } as const;
    const requests = await readRequests(id);
    if (req.requestId in requests) return { ok: true, project: current, changed: [], replayed: true } as const;
    if (req.rev !== current.rev) {
      return { ok: false, why: 'stale', error: 'The film changed since you last read it. Read it again and send the change once more.', project: current } as const;
    }
    const parsed = parseOps(req.ops);
    if (!parsed.ok) return { ok: false, why: 'invalid', error: parsed.error } as const;
    const list = parsed.ops;
    // A voice is only one the Mac has: the list is the system's, checked when the person or agent sets it.
    for (const named of voicesNamedIn(list)) {
      if (!(await voiceOnThisMac(named))) return { ok: false, why: 'invalid', error: `The voice "${named}" is not on this Mac. Pick one from the voice list.` } as const;
    }
    const result = apply(current, list, { spoken: await spokenOf(id, current), emptyShots: req.by === 'person' });
    if (!result.ok) return { ok: false, why: 'invalid', error: result.error } as const;

    await writeJson(fileOf(id, 'project.json'), result.project);
    await appendHistory(id, { at: Date.now(), by: req.by, rev: result.project.rev, ops: list, changed: result.changed, requestId: req.requestId });
    const stacks = await readStacks(id);
    const side = stacks[req.by];
    // Redo replays the change with its new ids written in (resolved), so later changes that name those ids still fit.
    side.undo = [...side.undo, { forward: result.resolved, inverse: result.inverse, rev: result.project.rev }].slice(-KEEP_STACK);
    side.redo = [];
    await writeJson(fileOf(id, 'stacks.json'), stacks);
    const kept = Object.entries({ ...requests, [req.requestId]: result.project.rev }).slice(-KEEP_REQUESTS);
    await writeJson(fileOf(id, 'requests.json'), Object.fromEntries(kept));
    bus.emit(`film:${id}`, { type: 'change', projectId: id, rev: result.project.rev, by: req.by, changed: result.changed, requestId: req.requestId } satisfies ChangeEvent);
    return { ok: true, project: result.project, changed: result.changed, replayed: false } as const;
  });
}

async function step(id: string, by: Who, direction: 'undo' | 'redo', requestId?: string): Promise<ChangeOutcome> {
  if (!PROJECT_ID.test(id)) return { ok: false, why: 'gone', error: 'There is no such film.' };
  return withLock(id, async () => {
    const current = await readProject(id);
    if (!current) return { ok: false, why: 'gone', error: 'There is no such film.' } as const;
    const stacks = await readStacks(id);
    const from = direction === 'undo' ? stacks[by].undo : stacks[by].redo;
    const to = direction === 'undo' ? stacks[by].redo : stacks[by].undo;
    const entry = from[from.length - 1];
    if (!entry) {
      return { ok: false, why: 'invalid', error: direction === 'undo' ? 'There is nothing to undo.' : 'There is nothing to redo.' } as const;
    }
    const ops = direction === 'undo' ? entry.inverse : entry.forward;
    const result = apply(current, ops, { internal: true, spoken: await spokenOf(id, current) });
    if (!result.ok) {
      return { ok: false, why: 'invalid', error: `That change no longer fits the film, so it cannot be ${direction === 'undo' ? 'undone' : 'redone'}: ${result.error}` } as const;
    }
    from.pop();
    to.push({ forward: entry.forward, inverse: entry.inverse, rev: result.project.rev });
    await writeJson(fileOf(id, 'project.json'), result.project);
    await writeJson(fileOf(id, 'stacks.json'), stacks);
    await appendHistory(id, { at: Date.now(), by, rev: result.project.rev, kind: direction, changed: result.changed });
    bus.emit(`film:${id}`, { type: 'change', projectId: id, rev: result.project.rev, by, changed: result.changed, requestId: requestId ?? `${by}-${direction}-${newId(4)}` } satisfies ChangeEvent);
    return { ok: true, project: result.project, changed: result.changed, replayed: false } as const;
  });
}

/** Takes back the last change of this person, or of the agent: never the other's. */
export const undoChange = (id: string, by: Who, requestId?: string) => step(id, by, 'undo', requestId);
/** Puts back the last change taken back by this person, or by the agent. */
export const redoChange = (id: string, by: Who, requestId?: string) => step(id, by, 'redo', requestId);

/** Whether this person can take a change back, or put one back. */
export async function historyOf(id: string, by: Who = 'person'): Promise<{ canUndo: boolean; canRedo: boolean }> {
  if (!PROJECT_ID.test(id)) return { canUndo: false, canRedo: false };
  const stacks = await readStacks(id);
  return { canUndo: stacks[by].undo.length > 0, canRedo: stacks[by].redo.length > 0 };
}

export async function listVersions(id: string): Promise<VersionInfo[]> {
  if (!PROJECT_ID.test(id)) return [];
  let names: string[] = [];
  try {
    names = await fs.readdir(path.join(dirOf(id), 'versions'));
  } catch {
    return [];
  }
  const out: VersionInfo[] = [];
  for (const name of names) {
    const v = await readJson<{ id: string; name: string; at: number }>(path.join(dirOf(id), 'versions', name));
    if (v) out.push({ id: v.id, name: v.name, at: v.at });
  }
  return out.sort((a, b) => a.at - b.at);
}

async function saveVersion(id: string, project: Project, name?: string): Promise<VersionInfo> {
  const existing = await listVersions(id);
  const vid = newId(6);
  const label = (name ?? '').trim().slice(0, LIMITS.words.name) || `Version ${existing.length + 1}`;
  const at = Date.now();
  await writeJson(path.join(dirOf(id), 'versions', `${vid}.json`), { id: vid, name: label, at, project });
  return { id: vid, name: label, at };
}

/** Keeps the film as it is now under a name. */
export async function createVersion(id: string, name?: string): Promise<VersionInfo> {
  if (!PROJECT_ID.test(id)) throw new Error('There is no such film.');
  return withLock(id, async () => {
    const project = await readProject(id);
    if (!project) throw new Error('There is no such film.');
    return saveVersion(id, project, name);
  });
}

/** Puts the film back to a named version. The film as it was just before is kept as "Before restore". */
export async function restoreVersion(id: string, versionId: string): Promise<ChangeOutcome> {
  if (!PROJECT_ID.test(id) || !VERSION_ID.test(versionId)) return { ok: false, why: 'gone', error: 'There is no such version.' };
  return withLock(id, async () => {
    const current = await readProject(id);
    if (!current) return { ok: false, why: 'gone', error: 'There is no such film.' } as const;
    const snap = await readJson<{ project: Project }>(path.join(dirOf(id), 'versions', `${versionId}.json`));
    if (!snap) return { ok: false, why: 'gone', error: 'There is no such version.' } as const;
    await saveVersion(id, current, 'Before restore');
    const restored: Project = { ...snap.project, id, rev: current.rev + 1, updatedAt: Date.now() };
    await writeJson(fileOf(id, 'project.json'), restored);
    await writeJson(fileOf(id, 'stacks.json'), emptyStacks());
    await appendHistory(id, { at: Date.now(), by: 'person', rev: restored.rev, kind: 'restore', versionId });
    bus.emit(`film:${id}`, { type: 'change', projectId: id, rev: restored.rev, by: 'person', changed: [], requestId: `restore-${newId(4)}` } satisfies ChangeEvent);
    return { ok: true, project: restored, changed: [], replayed: false } as const;
  });
}

/** A new film with the same words, shots and files, and no history. */
export async function duplicateProject(id: string): Promise<Project> {
  const source = await readProject(id);
  if (!source) throw new Error('There is no such film.');
  const newFilm = newId(8);
  const copy: Project = { ...source, id: newFilm, title: `${source.title} (copy)`.slice(0, LIMITS.words.name), rev: 0, createdAt: Date.now(), updatedAt: Date.now() };
  await writeJson(fileOf(newFilm, 'project.json'), copy);
  await fs.cp(path.join(dirOf(id), 'assets'), path.join(dirOf(newFilm), 'assets'), { recursive: true }).catch(() => undefined);
  return copy;
}

/** Moves the film to the trash. It is kept there until restored. */
export async function trashProject(id: string): Promise<void> {
  if (!PROJECT_ID.test(id)) throw new Error('There is no such film.');
  await fs.mkdir(trashRoot(), { recursive: true });
  await fs.rename(dirOf(id), path.join(trashRoot(), id));
}

/** The start picture of a film as a picture in its own files, for the start card. A clip's frame is made once and then kept. */
async function posterPictureOf(p: Project): Promise<string | null> {
  const start = startPicture(p);
  if (!start || start.take.kind !== 'clip') return null;
  const source = await readAsset(p.id, start.take.asset);
  if (!source) return null;
  const file = await posterFile(p, () => source.path, path.join(costudioRoot(), 'work', p.id));
  if (!file) return null;
  const stored = await storeAsset(p.id, 'picture', new Uint8Array(await fs.readFile(file)));
  return stored.ok ? stored.hash : null;
}

/** The voice names a list of changes sets, for a shot or for the film. */
function voicesNamedIn(list: Op[]): string[] {
  const names: string[] = [];
  for (const op of list) {
    if (op.op === 'set_shot' && typeof op.fields.voice === 'string') names.push(op.fields.voice);
    if (op.op === 'set' && op.fields.voice && typeof op.fields.voice.name === 'string') names.push(op.fields.voice.name);
  }
  return names;
}

/**
 * The real length of each shot's spoken line, where the voice has made it already (the film's own cache). A change is checked
 * against these lengths, so "the voice needs X s" is the real need. A line not yet made is estimated from its words.
 */
async function spokenOf(id: string, project: Project): Promise<Spoken> {
  const out: Spoken = {};
  if (!project.voice.on) return out;
  const workDir = path.join(costudioRoot(), 'work', id);
  for (const shot of project.shots) {
    const line = shot.line.trim();
    if (!line) continue;
    const made = await cachedSpoken(line, { voice: await voiceToSpeak(lineVoiceOf(shot, project.voice.name)), rate: project.voice.rate, cacheDir: workDir }).catch(() => null);
    if (made) out[shot.id] = { seconds: made.seconds, words: made.words };
  }
  return out;
}

/** What the start page shows for a film: its words, its planned length, its shot count and its poster. */
export function summaryOf(p: Project): ProjectSummary {
  // The start picture: the chosen frame, else the first still. A clip frame is made on demand (poster.ts) and shows on its own route.
  const start = startPicture(p);
  return {
    id: p.id,
    title: p.title,
    idea: p.idea,
    shots: p.shots.length,
    rev: p.rev,
    updatedAt: p.updatedAt,
    seconds: Math.round(p.shots.reduce((total, s) => total + s.seconds, 0) * 10) / 10,
    poster: start && start.take.kind === 'still' ? start.take.asset : null,
    formats: p.formats,
  };
}

export async function listTrash(): Promise<ProjectSummary[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(trashRoot());
  } catch {
    return [];
  }
  const out: ProjectSummary[] = [];
  for (const name of names) {
    if (!PROJECT_ID.test(name)) continue;
    const p = await readJson<Project>(path.join(trashRoot(), name, 'project.json'));
    if (p) out.push(summaryOf(p));
  }
  return out;
}

export async function restoreFromTrash(id: string): Promise<void> {
  if (!PROJECT_ID.test(id)) throw new Error('There is no such film.');
  await fs.rename(path.join(trashRoot(), id), dirOf(id));
}

const MIME_OF: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

/** Keeps a picture, sound or clip under its own hash, after checking its bytes. The same file is kept once. */
export async function storeAsset(
  id: string,
  kind: AssetKind,
  bytes: Uint8Array,
): Promise<{ ok: true; hash: string; ext: string; mime: string; kind: AssetKind; size: number } | { ok: false; reason: string }> {
  if (!PROJECT_ID.test(id) || !(await readProject(id))) return { ok: false, reason: 'There is no such film.' };
  const checked = checkAsset(kind, bytes);
  if (!checked.ok) return checked;
  const hash = createHash('sha256').update(bytes).digest('hex');
  const dir = path.join(dirOf(id), 'assets');
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, `${hash}.${checked.ext}`);
  const exists = await fs.stat(target).then(() => true, () => false);
  if (!exists) await writeBytesAtomic(target, bytes);
  return { ok: true, hash, ext: checked.ext, mime: checked.mime, kind, size: bytes.byteLength };
}

/** Moves a finished upload into the film's files under its hash. A file already there is kept once, and the temporary copy is removed. */
export async function adoptAssetFile(id: string, hash: string, ext: string, source: string): Promise<void> {
  if (!PROJECT_ID.test(id) || !HASH.test(hash)) throw new Error('There is no such film.');
  const dir = path.join(dirOf(id), 'assets');
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, `${hash}.${ext}`);
  const exists = await fs.stat(target).then(() => true, () => false);
  if (exists) await fs.rm(source, { force: true });
  else await fs.rename(source, target);
}

/** The file for a hash, for a route to serve in pieces. Null when there is none. */
export async function readAsset(id: string, hash: string): Promise<{ path: string; mime: string; size: number } | null> {
  if (!PROJECT_ID.test(id) || !HASH.test(hash)) return null;
  const dir = path.join(dirOf(id), 'assets');
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return null;
  }
  const name = names.find((n) => n.startsWith(`${hash}.`));
  if (!name) return null;
  const ext = name.slice(hash.length + 1);
  const stat = await fs.stat(path.join(dir, name));
  return { path: path.join(dir, name), mime: MIME_OF[ext] ?? 'application/octet-stream', size: stat.size };
}
