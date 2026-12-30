/**
 * A ledger of changes Tic made that can be taken back: a copy of the item before it was removed, or the id and fingerprint
 * of what was added. Kept in the Tic's own folder for 30 days. Nothing is sent anywhere.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { ticFolder } from '../store';

export const CHANGE_UNDO_DAYS = 30;
const DAY = 86_400_000;

export interface ChangeEntry {
  id: string;
  at: number;
  kind: 'calendar_added' | 'calendar_removed' | 'reminder_added' | 'reminder_done';
  /** The event's id now (for an add) or the id it had (for a removal). */
  eventId: string;
  /** For a removal: the copy taken before it was removed. */
  copy?: Record<string, unknown>;
  /** For an add: how the event looked when Tic added it. */
  fingerprint?: string;
  /** Guests were invited by this change: their notice cannot be taken back. */
  invited: boolean;
  state: 'open' | 'undone';
  /** A short label the person sees, such as the event title. */
  label: string;
}

const file = (ticId: string) => path.join(ticFolder(ticId), 'changes.json');

export async function readChanges(ticId: string): Promise<ChangeEntry[]> {
  try {
    return JSON.parse(await readFile(file(ticId), 'utf8')) as ChangeEntry[];
  } catch {
    return [];
  }
}

async function writeChanges(ticId: string, entries: ChangeEntry[]): Promise<void> {
  await mkdir(ticFolder(ticId), { recursive: true });
  const temp = `${file(ticId)}.${randomBytes(3).toString('hex')}.tmp`;
  await writeFile(temp, JSON.stringify(entries));
  await rename(temp, file(ticId));
}

export async function recordChange(ticId: string, entry: Omit<ChangeEntry, 'id' | 'state'>): Promise<ChangeEntry> {
  const made: ChangeEntry = { ...entry, id: randomBytes(4).toString('hex'), state: 'open' };
  const now = entry.at;
  const kept = (await readChanges(ticId)).filter((item) => now - item.at <= CHANGE_UNDO_DAYS * DAY);
  await writeChanges(ticId, [...kept, made]);
  return made;
}

/** The change to take back: the one named, or the newest one still open within 30 days, of one kind ('calendar' or 'reminder'). */
export async function openChange(ticId: string, id: string | undefined, now: number, kind: 'calendar' | 'reminder'): Promise<ChangeEntry | undefined> {
  const live = (await readChanges(ticId)).filter((item) => item.state === 'open' && item.kind.startsWith(kind) && now - item.at <= CHANGE_UNDO_DAYS * DAY);
  if (id) return live.find((item) => item.id === id);
  return live[live.length - 1];
}

export async function setChangeState(ticId: string, id: string, state: ChangeEntry['state']): Promise<void> {
  const entries = await readChanges(ticId);
  await writeChanges(ticId, entries.map((item) => (item.id === id ? { ...item, state } : item)));
}
