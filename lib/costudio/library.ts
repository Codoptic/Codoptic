/**
 * The library: people, places and looks saved once and used in any film. A film copies what it uses (its words, and its picture
 * under the film's own folder), so a later change or removal of a library entry never changes a film, and a film in the trash
 * never takes a picture from the library. A realistic picture of a real, named person is refused when it is saved and again
 * when it is used, by the same rule that refuses it in a shot (lib/media/safety.ts).
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { screenPrompt } from '../media/safety';
import { withFileLock } from '../code-space/runtime/fileLock';
import { writeFileAtomic } from '../code-space/runtime/atomicWrite';
import { checkAsset } from './assets';
import { freeBytesAt, lowSpaceWordsFor } from './freeSpace';

/** Room kept free after a library picture is written: the index and a copy while it is made. */
const LIBRARY_SPARE_BYTES = 1024 * 1024;
import { changeProject, costudioRoot, readAsset, readProject, storeAsset, type ChangeOutcome } from './store';
import { LIMITS, type Op, type Reference } from './types';

export const LIBRARY_KINDS = ['person', 'place', 'look'] as const;
/** Most entries one library keeps. A save past it is refused, so the file and its lookups stay small. */
export const MAX_LIBRARY_ENTRIES = 200;
/** Largest picture a library entry keeps (decoded bytes). */
export const MAX_LIBRARY_PICTURE = 8 * 1024 * 1024;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

export interface LibraryEntry {
  id: string;
  kind: LibraryKind;
  name: string;
  /** The words that go into every picture the entry appears in. */
  look: string;
  /** The picture, kept in the library's own folder under its hash. Null for words only. */
  asset: { hash: string; ext: string; mime: string } | null;
  at: number;
}

export type LibraryResult<T> = ({ ok: true } & T) | { ok: false; error: string };

const libraryRoot = () => path.join(costudioRoot(), 'library');
const indexFile = () => path.join(libraryRoot(), 'library.json');
const assetFile = (hash: string, ext: string) => path.join(libraryRoot(), 'assets', `${hash}.${ext}`);
const ID = /^[a-z0-9]{8,24}$/;

async function readIndex(): Promise<LibraryEntry[]> {
  let text: string;
  try {
    text = await fs.readFile(indexFile(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  try {
    const raw = JSON.parse(text) as { entries?: unknown };
    return Array.isArray(raw.entries) ? (raw.entries as LibraryEntry[]) : [];
  } catch {
    // A damaged index is kept beside the library, never overwritten, and the library starts again from what it can read.
    await fs.rename(indexFile(), `${indexFile()}.damaged-${Date.now()}`).catch(() => undefined);
    return [];
  }
}

async function writeIndex(entries: LibraryEntry[]): Promise<void> {
  await fs.mkdir(libraryRoot(), { recursive: true });
  await writeFileAtomic(indexFile(), JSON.stringify({ entries }, null, 2));
}

/** Reads and changes the index under one lock, so two saves at once keep both entries. */
function changeIndex<T>(change: (entries: LibraryEntry[]) => Promise<{ entries: LibraryEntry[]; result: T }>): Promise<T> {
  return withFileLock(indexFile(), async () => {
    await fs.mkdir(libraryRoot(), { recursive: true });
    const { entries, result } = await change(await readIndex());
    await writeIndex(entries);
    return result;
  });
}

/**
 * The file of a library picture, found by its hash through the index: only a picture an entry holds is served. Null when no
 * entry holds it.
 */
export async function libraryPictureFor(hash: string): Promise<{ path: string; mime: string } | null> {
  if (!/^[a-f0-9]{64}$/.test(hash)) return null;
  const entry = (await readIndex()).find((e) => e.asset?.hash === hash);
  if (!entry?.asset) return null;
  const file = assetFile(entry.asset.hash, entry.asset.ext);
  const exists = await fs.stat(file).then(() => true, () => false);
  return exists ? { path: file, mime: entry.asset.mime } : null;
}

export async function listLibrary(): Promise<LibraryEntry[]> {
  return readIndex();
}

/** The refusal for a name and look with, or without, a picture: the same rule a shot's picture meets. Null when it may be used. */
function refusalFor(name: string, look: string, withPicture: boolean): string | null {
  const screen = screenPrompt(`${name}\n${look}`, { references: withPicture ? 1 : 0 });
  return screen.ok ? null : screen.reason;
}

/** Saves a person, place or look to the library, with an optional picture. Refused when the rule refuses it. */
export async function saveToLibrary(input: {
  kind: string;
  name: unknown;
  look: unknown;
  picture?: Uint8Array;
  newId?: () => string;
  /** Free bytes where the library is kept. A test replaces the disk read. */
  freeBytes?: (dir: string) => Promise<number | null>;
}): Promise<LibraryResult<{ entry: LibraryEntry }>> {
  const kind = String(input.kind) as LibraryKind;
  if (!(LIBRARY_KINDS as readonly string[]).includes(kind)) return { ok: false, error: 'A library entry is a person, a place or a look.' };
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) return { ok: false, error: 'Give the entry a name, such as "The baker".' };
  if (name.length > LIMITS.words.name) return { ok: false, error: `The name is ${name.length} characters. The most is ${LIMITS.words.name}: shorten it.` };
  const look = typeof input.look === 'string' ? input.look.trim() : '';
  if (look.length > LIMITS.words.picture) return { ok: false, error: `The look is ${look.length} characters. The most is ${LIMITS.words.picture}: shorten it.` };
  const refused = refusalFor(name, look, input.picture !== undefined);
  if (refused) return { ok: false, error: refused };
  let asset: LibraryEntry['asset'] = null;
  if (input.picture) {
    const checked = checkAsset('picture', input.picture);
    if (!checked.ok) return { ok: false, error: checked.reason };
    const hash = createHash('sha256').update(input.picture).digest('hex');
    // The room is checked before anything is written: a full disk leaves the library as it was.
    const low = lowSpaceWordsFor(await (input.freeBytes ?? freeBytesAt)(libraryRoot()), input.picture.length * 2 + LIBRARY_SPARE_BYTES);
    if (low) return { ok: false, error: low };
    await fs.mkdir(path.join(libraryRoot(), 'assets'), { recursive: true });
    const target = assetFile(hash, checked.ext);
    const exists = await fs.stat(target).then(() => true, () => false);
    if (!exists) await fs.writeFile(target, input.picture);
    asset = { hash, ext: checked.ext, mime: checked.mime };
  }
  const id = (input.newId ?? defaultId)();
  const entry: LibraryEntry = { id, kind, name, look, asset, at: Date.now() };
  const full = await changeIndex(async (entries) => {
    if (entries.length >= MAX_LIBRARY_ENTRIES) return { entries, result: true };
    return { entries: [...entries, entry], result: false };
  });
  if (full) return { ok: false, error: `The library holds ${MAX_LIBRARY_ENTRIES} entries. Remove one before saving another.` };
  return { ok: true, entry };
}

const defaultId = () => createHash('sha256').update(`${Date.now()}${Math.random()}`).digest('hex').slice(0, 12);

/** Renames an entry. The name is checked by the same rule as a save: a realistic picture of a real, named person stays refused. */
export async function renameInLibrary(id: string, name: unknown): Promise<LibraryResult<{ entry: LibraryEntry }>> {
  if (!ID.test(id)) return { ok: false, error: 'There is no such library entry.' };
  const clean = typeof name === 'string' ? name.trim() : '';
  if (!clean) return { ok: false, error: 'Give the entry a name, such as "The baker".' };
  if (clean.length > LIMITS.words.name) return { ok: false, error: `The name is ${clean.length} characters. The most is ${LIMITS.words.name}: shorten it.` };
  type Renamed = { error: string } | { entry: LibraryEntry };
  const result = await changeIndex<Renamed>(async (entries) => {
    const entry = entries.find((e) => e.id === id);
    if (!entry) return { entries, result: { error: 'There is no such library entry.' } };
    const refused = refusalFor(clean, entry.look, entry.asset !== null);
    if (refused) return { entries, result: { error: refused } };
    const renamed: LibraryEntry = { ...entry, name: clean };
    return { entries: entries.map((e) => (e.id === id ? renamed : e)), result: { entry: renamed } };
  });
  return 'error' in result ? { ok: false, error: result.error } : { ok: true, entry: result.entry };
}

/**
 * Saves a shot's person, place or look to the library: its picture words, and its chosen still as the picture when it has one.
 * The same refusal applies as for any save.
 */
export async function saveShotToLibrary(projectId: string, input: { shot: string; kind: unknown; name: unknown; newId?: () => string; freeBytes?: (dir: string) => Promise<number | null> }): Promise<LibraryResult<{ entry: LibraryEntry }>> {
  const project = await readProject(projectId);
  if (!project) return { ok: false, error: 'There is no such film.' };
  const shot = project.shots.find((x) => x.id === input.shot);
  if (!shot) return { ok: false, error: 'There is no such shot.' };
  const take = shot.still ? shot.takes.find((t) => t.id === shot.still) : undefined;
  let picture: Uint8Array | undefined;
  if (take && take.kind === 'still') {
    const file = await readAsset(projectId, take.asset);
    if (!file) return { ok: false, error: 'The shot\'s picture is missing from the film. Make a new picture and try again.' };
    picture = new Uint8Array(await fs.readFile(file.path));
  }
  return saveToLibrary({ kind: String(input.kind), name: input.name, look: shot.picture, picture, newId: input.newId, freeBytes: input.freeBytes });
}

/** Removes an entry. Its picture is removed only when no other entry holds the same picture; films have their own copies. */
export async function removeFromLibrary(id: string): Promise<LibraryResult<{ removed: boolean }>> {
  if (!ID.test(id)) return { ok: false, error: 'There is no such library entry.' };
  const result = await changeIndex(async (entries) => {
    const gone = entries.find((e) => e.id === id);
    const rest = entries.filter((e) => e.id !== id);
    return { entries: gone ? rest : entries, result: { gone, rest } };
  });
  const { gone, rest } = result;
  if (!gone) return { ok: true, removed: false };
  if (gone.asset && !rest.some((e) => e.asset?.hash === gone.asset!.hash)) {
    await fs.rm(assetFile(gone.asset.hash, gone.asset.ext), { force: true });
  }
  return { ok: true, removed: true };
}

/**
 * Uses a library entry in a film: its picture is copied into the film's own files, and the film gets a reference with the entry's
 * words. The refusal is the same as at save. `rev` is the film's revision the person has read (a stale one is refused).
 */
export async function placeFromLibrary(
  projectId: string,
  entryId: string,
  req: { rev: number; requestId: string; by: 'person' | 'agent'; shot?: string },
): Promise<LibraryResult<{ outcome: ChangeOutcome; reference: Reference }>> {
  if (!ID.test(entryId)) return { ok: false, error: 'There is no such library entry.' };
  const entry = (await readIndex()).find((e) => e.id === entryId);
  if (!entry) return { ok: false, error: 'There is no such library entry. It may have been removed.' };
  const refused = refusalFor(entry.name, entry.look, entry.asset !== null);
  if (refused) return { ok: false, error: refused };
  const project = await readProject(projectId);
  if (!project) return { ok: false, error: 'There is no such film.' };
  let asset: string | null = null;
  if (entry.asset) {
    const bytes = await fs.readFile(assetFile(entry.asset.hash, entry.asset.ext)).catch(() => null);
    if (!bytes) return { ok: false, error: 'The library picture is missing. Save the entry again with its picture.' };
    const stored = await storeAsset(projectId, 'picture', new Uint8Array(bytes));
    if (!stored.ok) return { ok: false, error: stored.reason };
    asset = stored.hash;
  }
  const reference: Reference = { id: `lib-${entry.id}`, name: entry.name, kind: entry.kind === 'look' ? 'style' : entry.kind, look: entry.look, asset };
  // The reference and, when a shot was named, its place in that shot are one change: one Undo step.
  const ops: Op[] = [{ op: 'set_reference', reference }];
  const shot = req.shot ? project.shots.find((x) => x.id === req.shot) : undefined;
  if (req.shot && !shot) return { ok: false, error: 'There is no such shot.' };
  if (shot && !shot.references.includes(reference.id)) ops.push({ op: 'set_shot', id: shot.id, fields: { references: [...shot.references, reference.id] } });
  const outcome = await changeProject(projectId, { rev: req.rev, requestId: req.requestId, by: req.by, ops });
  return { ok: true, outcome, reference };
}
