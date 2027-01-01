import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from './atomicWrite';
import { journalFile } from './loopJournal/store';
import { loadMission, missionFile, updateMission } from './missionStore';
import { personMessageFile } from './personMessageLog';
import { todoFile } from './todoBoard';
import { workFile } from './workTracker';

/**
 * What a conversation remembers outside its messages: the mission, the requirements, the to-do list, the person's own words and the
 * loop journal. They are shown to the agent at every turn, so going back to a message must take them back too: with only the messages
 * cut, the agent was still told, as a direction to follow, the very thing the person had just taken back.
 *
 * A copy is kept as each message of the person starts its run, and put back from there.
 */
const files = (root: string, sessionId: string): Record<string, string> => ({
  mission: missionFile(root, sessionId),
  work: workFile(root, sessionId),
  todos: todoFile(root, sessionId),
  words: personMessageFile(sessionId),
  journal: journalFile(sessionId),
});

/** Messages a conversation can go back over with its records. */
const KEPT = 60;

const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
const folderOf = (sessionId: string) => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_session-records', digest(sessionId));
const copyOf = (sessionId: string, runId: string) => path.join(folderOf(sessionId), `${digest(runId)}.json`);

/** The records as they are before a run changes them. Null for one that does not exist yet. */
export async function keepSessionRecords(root: string, sessionId: string, runId: string): Promise<void> {
  const kept: Record<string, string | null> = {};
  for (const [name, file] of Object.entries(files(root, sessionId))) kept[name] = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  await fs.mkdir(folderOf(sessionId), { recursive: true, mode: 0o700 });
  await writeFileAtomic(copyOf(sessionId, runId), JSON.stringify({ version: 1, at: Date.now(), kept }), 0o600);
  const copies = await fs.readdir(folderOf(sessionId));
  if (copies.length <= KEPT) return;
  const aged = await Promise.all(copies.map(async (name) => ({ file: path.join(folderOf(sessionId), name), at: (await fs.stat(path.join(folderOf(sessionId), name)).catch(() => null))?.mtimeMs ?? 0 })));
  const pruned = aged.sort((a, b) => b.at - a.at).slice(KEPT);
  for (const old of pruned) await fs.rm(old.file, { force: true });
  // A run whose record is pruned by retention lets go its app-card files too (lib/mcpApps/owners.ts names runs by the same digest).
  const { forgetKeptCards } = await import('@/lib/mcpApps/owners');
  await forgetKeptCards(sessionId, pruned.map((old) => path.basename(old.file, '.json'))).catch(() => undefined);
}

/** Puts them back as they were when that run started. False when no copy was kept (a message from before this existed). */
export async function restoreSessionRecords(root: string, sessionId: string, runId: string): Promise<boolean> {
  const raw = await fs.readFile(copyOf(sessionId, runId), 'utf8').catch(() => null);
  if (raw === null) return false;
  const { kept } = JSON.parse(raw) as { kept: Record<string, string | null> };
  // What was spent stays spent: going back does not give a limit its money or its time again.
  const spent = (await loadMission(root, sessionId).catch(() => null))?.budget;
  for (const [name, file] of Object.entries(files(root, sessionId))) {
    const before = kept[name];
    if (typeof before === 'string') {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await writeFileAtomic(file, before, 0o600);
    } else await fs.rm(file, { force: true });
  }
  if (spent) await updateMission(root, sessionId, (mission) => { mission.budget = spent; });
  return true;
}

export const forgetSessionRecords = (sessionId: string): Promise<void> => fs.rm(folderOf(sessionId), { recursive: true, force: true });
