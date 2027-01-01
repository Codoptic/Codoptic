/**
 * Tic's records, on this Mac only: one folder per Tic under Codoptic's own folder, with the conversation as one line per
 * entry and the rest as one JSON file written atomically. Writes to one Tic happen in turn.
 */
import { appendFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import type { Checkpoint, Choices, Entry, Feedback, TicProfile, TicState } from './types';
import { changed } from './live';
import { digestOf as runDigestOf, forgetKeptCards } from '@/lib/mcpApps/owners';
import { dropEndedPrivate } from './conversations';
import { shared } from './shared';

export function ticRoot(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'tic');
}

export const newId = (prefix: string): string => `${prefix}_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;

const ID = /^[a-z0-9_-]{1,64}$/i;

/** A Tic's folder. The id reaches here from requests, so it may only be a plain name. */
export function ticFolder(id: string): string {
  if (!ID.test(id)) throw new Error('Unknown Tic.');
  return path.join(ticRoot(), id);
}

/** Work on one file at a time, so two writers never interleave. */
const queues = shared('store.queues', () => new Map<string, Promise<unknown>>());
export function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  queues.set(key, next.catch(() => undefined));
  return next;
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw error;
  }
  // A damaged file is an error to show, not an empty one to overwrite.
  return JSON.parse(text) as T;
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, 0o600);
}

const profilesFile = () => path.join(ticRoot(), 'tics.json');

export const listTics = (): Promise<TicProfile[]> => readJson<TicProfile[]>(profilesFile(), []);

/** The first Tic is made when it is first wanted. */
export function firstTic(): Promise<TicProfile> {
  return inTurn(profilesFile(), async () => {
    const tics = await listTics();
    if (tics[0]) return tics[0];
    const tic: TicProfile = { id: newId('tic'), name: 'Tic', colour: 'blue', about: '', createdAt: Date.now() };
    await writeJson(profilesFile(), [tic]);
    return tic;
  });
}

/** Sets or clears the agent on a Tic. Clearing is explicit: saveTic keeps an agent it is not given. */
export function setTicAgent(id: string, agent: TicProfile['agent'] | null): Promise<TicProfile> {
  return inTurn(profilesFile(), async () => {
    const tics = await listTics();
    const found = tics.find((other) => other.id === id);
    if (!found) throw new Error('Unknown Tic.');
    const saved: TicProfile = { ...found };
    delete saved.agent;
    if (agent) saved.agent = agent;
    await writeJson(profilesFile(), tics.map((other) => (other.id === id ? saved : other)));
    changed();
    return saved;
  });
}

export function saveTic(tic: Omit<TicProfile, 'id' | 'createdAt'> & { id?: string }): Promise<TicProfile> {
  return inTurn(profilesFile(), async () => {
    const tics = await listTics();
    const name = tic.name.trim().slice(0, 40);
    if (!name) throw new Error('A Tic needs a name.');
    if (tics.some((other) => other.id !== tic.id && other.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a Tic called ${name}.`);
    const found = tics.find((other) => other.id === tic.id);
    const agent = tic.agent ?? found?.agent;
    const temporary = tic.temporary ?? found?.temporary;
    const saved: TicProfile = { id: found?.id ?? newId('tic'), createdAt: found?.createdAt ?? Date.now(), name, colour: tic.colour, about: tic.about.slice(0, 4_000), ...(agent ? { agent } : {}), ...(temporary ? { temporary: true } : {}) };
    await writeJson(profilesFile(), found ? tics.map((other) => (other.id === saved.id ? saved : other)) : [...tics, saved]);
    changed();
    return saved;
  });
}

export function removeTic(id: string): Promise<void> {
  return inTurn(profilesFile(), async () => {
    const tics = await listTics();
    if (tics.length <= 1) throw new Error('Keep at least one Tic.');
    await writeJson(profilesFile(), tics.filter((tic) => tic.id !== id));
    // The app-card pages and answers kept for this Tic go with it (lib/mcpApps/owners.ts).
    await forgetKeptCards(id).catch(() => undefined);
    await rm(ticFolder(id), { recursive: true, force: true });
    changed();
  });
}

const EMPTY: TicState = { memory: [], tasks: [], rules: [], approvals: [] };
const stateFile = (id: string) => path.join(ticFolder(id), 'state.json');

export async function readState(id: string): Promise<TicState> {
  return { ...structuredClone(EMPTY), ...(await readJson<Partial<TicState>>(stateFile(id), {})) };
}

/** Read, change and write as one step. What `change` returns is returned. */
export function updateState<T>(id: string, change: (state: TicState) => T): Promise<T> {
  return inTurn(stateFile(id), async () => {
    const state = await readState(id);
    const result = change(state);
    await writeJson(stateFile(id), state);
    changed(id);
    return result;
  });
}

const threadFile = (id: string) => path.join(ticFolder(id), 'thread.jsonl');

export function appendEntry(id: string, entry: Omit<Entry, 'id' | 'at'>): Promise<Entry> {
  const file = threadFile(id);
  return inTurn(file, async () => {
    const full: Entry = { id: newId('e'), at: Date.now(), ...entry };
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await appendFile(file, `${JSON.stringify(full)}\n`, { mode: 0o600 });
    changed(id);
    return full;
  });
}

/** Puts choices on one saved reply. The whole conversation file is rewritten, under the same lock as appends. */
export function attachChoices(id: string, entryId: string, choices: Choices): Promise<void> {
  const file = threadFile(id);
  return inTurn(file, async () => {
    const entries = await readThread(id);
    const index = entries.findIndex((entry) => entry.id === entryId);
    if (index < 0) return;
    entries[index] = { ...entries[index]!, choices };
    await writeFileAtomic(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''), 0o600);
    changed(id);
  });
}

/** Marks a saved reply as one a routine wrote (a brief or a research digest). */
/** Adds words to the end of a saved entry, so one reply can carry an extra line written after it was made. */
export function addToEntry(id: string, entryId: string, words: string): Promise<void> {
  const file = threadFile(id);
  return inTurn(file, async () => {
    const entries = await readThread(id);
    const index = entries.findIndex((entry) => entry.id === entryId);
    if (index < 0) return;
    entries[index] = { ...entries[index]!, text: `${entries[index]!.text}\n\n${words}` };
    await writeFileAtomic(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''), 0o600);
    changed(id);
  });
}

/** The most made files the record keeps; an older one is forgotten and reads back as the person's own. */
const MADE_FILES_MAX = 500;

/** Records that Tic itself created this folder, by its inode and birth time, so a folder the person renamed or made again does not match. */
export async function markMadeFolder(id: string, folder: string, outside = true): Promise<void> {
  const info = await stat(folder).catch(() => null);
  if (!info?.isDirectory()) return;
  await updateState(id, (state) => {
    const kept = Object.entries(state.madeFolders ?? {}).filter(([name]) => existsSync(name));
    kept.push([folder, { ino: info.ino, birth: info.birthtimeMs, outside }]);
    state.madeFolders = Object.fromEntries(kept.slice(-MADE_FILES_MAX));
  });
}

/** The mark of a folder only when Tic created this very one: the record exists and the inode and birth time still match. */
export async function madeFolderMark(id: string, folder: string): Promise<{ outside: boolean } | null> {
  const kept = (await readState(id)).madeFolders?.[folder];
  if (!kept) return null;
  const info = await stat(folder).catch(() => null);
  return info?.isDirectory() && info.ino === kept.ino && info.birthtimeMs === kept.birth ? { outside: kept.outside !== false } : null;
}

async function digestOf(file: string): Promise<string | null> {
  try {
    return createHash('sha256').update(await readFile(file)).digest('hex');
  } catch {
    return null;
  }
}

/** Records that Tic wrote this file in a conversation: the file keeps that conversation's mark, with a hash of what was written. */
export async function markMadeFile(id: string, file: string, mark: { private: boolean; outside?: boolean; goal?: string }): Promise<void> {
  const hash = await digestOf(file);
  if (!hash) return;
  await updateState(id, (state) => {
    // Entries whose file is gone are dropped, and the newest MADE_FILES_MAX are kept, so the record never grows for ever.
    const kept = new Map(Object.entries(state.madeFiles ?? {}).filter(([name]) => existsSync(name)));
    kept.delete(file);
    kept.set(file, { private: mark.private === true, outside: mark.outside !== false, hash, ...(mark.goal ? { goal: mark.goal } : {}) });
    state.madeFiles = Object.fromEntries([...kept].slice(-MADE_FILES_MAX));
  });
}

/** The mark of a file Tic wrote, or null when Tic did not write it, or the person has changed it since. */
export async function madeFileMark(id: string, file: string): Promise<{ private: boolean; outside: boolean; goal?: string } | null> {
  const kept = (await readState(id)).madeFiles?.[file];
  if (!kept) return null;
  return (await digestOf(file)) === kept.hash ? { private: kept.private, outside: kept.outside !== false, ...(kept.goal ? { goal: kept.goal } : {}) } : null;
}

export function setEntryDigest(id: string, entryId: string, digest: NonNullable<Entry['digest']>): Promise<void> {
  const file = threadFile(id);
  return inTurn(file, async () => {
    const entries = await readThread(id);
    const index = entries.findIndex((entry) => entry.id === entryId);
    if (index < 0) return;
    entries[index] = { ...entries[index]!, digest };
    await writeFileAtomic(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''), 0o600);
    changed(id);
  });
}

/** Puts the person's rating on one saved reply, or takes it off with null. False when the reply is not there. */
export function setEntryFeedback(id: string, entryId: string, feedback: Feedback | null): Promise<boolean> {
  const file = threadFile(id);
  return inTurn(file, async () => {
    const entries = await readThread(id);
    const index = entries.findIndex((entry) => entry.id === entryId);
    if (index < 0) return false;
    const next: Entry = { ...entries[index]! };
    if (feedback) next.feedback = feedback;
    else delete next.feedback;
    entries[index] = next;
    await writeFileAtomic(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''), 0o600);
    changed(id);
    return true;
  });
}

/** Changes one saved entry in place and rewrites the thread under the same lock. False when the entry is not there. */
export function patchEntry(id: string, entryId: string, change: (entry: Entry) => void): Promise<boolean> {
  const file = threadFile(id);
  return inTurn(file, async () => {
    const entries = await readThread(id);
    const index = entries.findIndex((entry) => entry.id === entryId);
    if (index < 0) return false;
    const next: Entry = { ...entries[index]! };
    change(next);
    entries[index] = next;
    await writeFileAtomic(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''), 0o600);
    changed(id);
    return true;
  });
}

export async function readThread(id: string): Promise<Entry[]> {
  let text: string;
  try {
    text = await readFile(threadFile(id), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const entries: Entry[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    // A line cut short by a crash is left out; the rest of the conversation stays readable.
    try { entries.push(JSON.parse(line) as Entry); } catch { /* skip */ }
  }
  return entries;
}

const checkpointFile = (id: string) => path.join(ticFolder(id), 'checkpoint.json');

/** Tic's notes on the older part of its conversation, beside the thread. Null until a window has moved. */
export const readCheckpoint = (id: string): Promise<Checkpoint | null> => readJson<Checkpoint | null>(checkpointFile(id), null);

export function writeCheckpoint(id: string, checkpoint: Checkpoint): Promise<void> {
  const file = checkpointFile(id);
  return inTurn(file, () => writeJson(file, checkpoint));
}

/**
 * Removes private chats that have ended from the thread, and the notes kept for them. The newest conversation is never
 * touched. Called after a new conversation has started, so a private chat stays on this Mac only until the next one begins.
 */
export function purgeEndedPrivate(id: string): Promise<void> {
  const file = threadFile(id);
  return inTurn(file, async () => {
    const { kept, dropped } = dropEndedPrivate(await readThread(id));
    if (!dropped.length) return;
    await writeFileAtomic(file, kept.map((entry) => `${JSON.stringify(entry)}\n`).join(''), 0o600);
    // The app-card pages and answers of the dropped chat go with it (lib/mcpApps/owners.ts).
    const runs = dropped.flatMap((entry) => (entry.appView?.keep?.run ? [runDigestOf(entry.appView.keep.run)] : []));
    if (runs.length) await forgetKeptCards(id, runs).catch(() => undefined);
    const notes = await readCheckpoint(id).catch(() => null);
    if (notes && dropped.some((entry) => entry.id === notes.from)) await rm(checkpointFile(id), { force: true });
    changed(id);
  });
}
