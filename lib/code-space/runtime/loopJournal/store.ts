import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '../atomicWrite';
import { withFileLock } from '../fileLock';
import { emptyJournal, type Journal } from './journal';

/**
 * A conversation's journal and its saved carry-over, on disk so they survive a restart and a compaction. Like the goal
 * and wake stores, one file per conversation, named by a hash of its id.
 */
const root = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_journals');
const fileFor = (sessionId: string, kind: 'journal' | 'carry') => path.join(root(), `${createHash('sha256').update(`${kind}:${sessionId}`).digest('hex').slice(0, 32)}.${kind === 'journal' ? 'json' : 'txt'}`);

export async function loadJournal(sessionId: string, now = Date.now()): Promise<Journal> {
  try {
    const parsed = JSON.parse(await fs.readFile(fileFor(sessionId, 'journal'), 'utf8')) as Journal;
    if (parsed?.version === 1 && parsed.sessionId === sessionId && Array.isArray(parsed.rounds)) return parsed;
  } catch {
    // Not there yet, or damaged: a new journal starts, and the damaged file is replaced on the next save.
  }
  return emptyJournal(sessionId, now);
}

/** Applies a change under a lock, so two records in one conversation cannot overwrite each other. */
export async function changeJournal<T>(sessionId: string, change: (journal: Journal) => Promise<T> | T): Promise<T> {
  await fs.mkdir(root(), { recursive: true, mode: 0o700 });
  const file = fileFor(sessionId, 'journal');
  return withFileLock(file, async () => {
    const journal = await loadJournal(sessionId);
    const before = JSON.stringify(journal);
    const result = await change(journal);
    if (JSON.stringify(journal) !== before) await writeFileAtomic(file, JSON.stringify(journal), 0o600);
    return result;
  });
}

/** The journal as a compaction left it: the text carried over, kept word for word. */
export async function saveCarry(sessionId: string, text: string): Promise<void> {
  await fs.mkdir(root(), { recursive: true, mode: 0o700 });
  await writeFileAtomic(fileFor(sessionId, 'carry'), text, 0o600);
}

export const loadCarry = (sessionId: string): Promise<string | null> => fs.readFile(fileFor(sessionId, 'carry'), 'utf8').catch(() => null);
