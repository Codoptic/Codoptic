import { removeRetainedHelpersOf } from './helperRetain';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { processShared } from '@/lib/processShared';
import { writeFileAtomic } from './atomicWrite';
import { titleOf, type RunIndexRecord } from './runIndex';

/**
 * What the person changed about the list of conversations: removed ones, new titles, moves to another project, and folders that were renamed.
 *
 * The list is worked out from run records, so without this a conversation deleted on the page came back with the next look at the
 * server, and one that was never opened on that page could not be renamed or deleted at all. The run records stay as they are:
 * the run board and the agent's own search of past work read them.
 */
const Changes = z.object({
  version: z.literal(1),
  removed: z.record(z.string(), z.number()),
  titles: z.record(z.string(), z.string()),
  /** Short names Codoptic made from what was first asked. A name the person gave comes before it. */
  named: z.record(z.string(), z.string()).default({}),
  moved: z.record(z.string(), z.string()),
  /** Conversations put under another project, by id. */
  placed: z.record(z.string(), z.string()).default({}),
  /** Conversations put away under Archived, by id, with when. Still on the list for whoever looks for them; the mark is kept with the conversation. */
  archived: z.record(z.string(), z.number()).default({}),
  /** Conversations kept on top, by id, with when. */
  pinned: z.record(z.string(), z.number()).default({}),
  /** Runs the conversation went back to before: what they said and did is no longer part of it. */
  takenBack: z.record(z.string(), z.number()).default({}),
});
type Changes = z.infer<typeof Changes>;

/** More than the run records kept, so an entry outlives the runs it speaks of. */
const KEPT = 2_000;
const bare = (root: string) => root.replace(/\/+$/, '');
const file = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_conversations', 'list.json');

async function read(): Promise<Changes> {
  const none: Changes = { version: 1, removed: {}, titles: {}, named: {}, moved: {}, placed: {}, archived: {}, pinned: {}, takenBack: {} };
  try {
    const parsed = Changes.safeParse(JSON.parse(await fs.readFile(file(), 'utf8')));
    return parsed.success ? parsed.data : none;
  } catch {
    return none;
  }
}

const line = processShared('conversationList', () => ({ last: Promise.resolve() as Promise<unknown> }));

/** One change at a time, so two sent together are both kept. */
function change(edit: (changes: Changes) => void): Promise<void> {
  const mine = line.last.then(async () => {
    const changes = await read();
    edit(changes);
    for (const key of ['removed', 'titles', 'named', 'moved', 'placed', 'archived', 'pinned', 'takenBack'] as const) changes[key] = Object.fromEntries(Object.entries(changes[key]).slice(-KEPT)) as never;
    await writeFileAtomic(file(), JSON.stringify(changes), 0o600);
  });
  line.last = mine.catch(() => undefined);
  return mine.then(() => { for (const tell of [...listeners]) tell(); });
}

const listeners = processShared('conversationList.listeners', () => new Set<() => void>());
/** Called after each change, whichever page made it. Returns how to stop. */
export function onConversationListChange(tell: () => void): () => void {
  listeners.add(tell);
  return () => void listeners.delete(tell);
}

/** A conversation's name: the one the person gave it, else the short one made for it. None when it has neither. */
export const givenName = async (sessionId: string): Promise<string | undefined> => (await givenNames())[sessionId];

/** Every conversation's name, by its id. */
export const givenNames = async (): Promise<Record<string, string>> => {
  const { named, titles } = await read();
  return { ...named, ...titles };
};

/**
 * What each conversation among these runs is called: its name (given by the person, or made for it), else what it was first asked (the first run's title).
 * A run's own title is what it was asked; this is the name its conversation carries on every page.
 */
export function conversationNames(runs: ReadonlyArray<Pick<RunIndexRecord, 'sessionId' | 'startedAt' | 'title'>>, titles: Readonly<Record<string, string>>): Map<string, string> {
  const first = new Map<string, { startedAt: number; title: string }>();
  for (const run of runs) if (run.startedAt < (first.get(run.sessionId)?.startedAt ?? Infinity)) first.set(run.sessionId, run);
  const names = new Map<string, string>();
  for (const [sessionId, run] of first) names.set(sessionId, titles[sessionId] ?? run.title);
  return names;
}

/** Takes conversations off the list. Their history is deleted only with `history`, which a screen passes once it has said so. */
export const removeConversations = async (sessionIds: readonly string[], now = Date.now(), { history = false }: { history?: boolean } = {}): Promise<void> => {
  await change((changes) => {
    for (const id of sessionIds) {
      delete changes.removed[id];
      changes.removed[id] = now;
      delete changes.titles[id];
      delete changes.named[id];
    }
  });
  // Nothing may wake a removed conversation: its wait, its watches and their commands end with it.
  const [{ cancelWake }, { monitorsOf, stopMonitor }] = await Promise.all([import('./wakes/dispatcher'), import('./wakes/monitors')]);
  for (const id of sessionIds) {
    await cancelWake(id).catch(() => null);
    for (const monitor of await monitorsOf(id).catch(() => [])) await stopMonitor(id, monitor.id).catch(() => null);
  }
  if (!history) return;
  const { forgetPersonMessages } = await import('./personMessageLog');
  const { forgetSessionRecords } = await import('./sessionRecords');
  const { forgetKeptCards } = await import('@/lib/mcpApps/owners');
  for (const id of sessionIds) {
    await forgetPersonMessages(id).catch(() => undefined);
    await forgetSessionRecords(id).catch(() => undefined);
    // The app-card pages and answers its runs kept go with it (lib/mcpApps/owners.ts).
    await forgetKeptCards(id).catch(() => undefined);
  }
  // The event logs of a removed conversation go with it; the logs of every other conversation stay.
  await (await import('./eventStore')).getEventStore().removeLogsOf(sessionIds).catch(() => undefined);
  removeRetainedHelpersOf(sessionIds);
};

export const archiveConversations = (sessionIds: readonly string[], now = Date.now()): Promise<void> =>
  change((changes) => {
    for (const id of sessionIds) changes.archived[id] = now;
  });

export const unarchiveConversations = (sessionIds: readonly string[]): Promise<void> =>
  change((changes) => {
    for (const id of sessionIds) delete changes.archived[id];
  });

/** The conversations put away under Archived. */
export const archivedIds = async (): Promise<Set<string>> => new Set(Object.keys((await read()).archived));

/** Keeps a conversation on top of the list, or lets it go. */
export const pinConversation = (sessionId: string, on: boolean, now = Date.now()): Promise<void> => change((changes) => {
  if (on) changes.pinned[sessionId] = now;
  else delete changes.pinned[sessionId];
});
export const pinnedIds = async (): Promise<Set<string>> => new Set(Object.keys((await read()).pinned));

/** The conversation went back to before these runs. */
export const takeBackRuns = (runIds: readonly string[], now = Date.now()): Promise<void> => change((changes) => {
  for (const id of runIds) changes.takenBack[id] = now;
});
export const takenBackRuns = async (): Promise<Set<string>> => new Set(Object.keys((await read()).takenBack));

export const renameConversation = (sessionId: string, title: string): Promise<void> => change((changes) => void (changes.titles[sessionId] = title));

/** The short name made for a conversation from its first message. Kept here, so every page and device shows the same one. */
export const nameConversation = (sessionId: string, title: string): Promise<void> => change((changes) => void (changes.named[sessionId] = title));

/** A project's folder has a new path: conversations that ran under the old one belong to the new one. */
export const moveConversations = (from: string, to: string): Promise<void> =>
  change((changes) => {
    const [old, next] = [bare(from), bare(to)];
    for (const [key, value] of Object.entries(changes.moved)) if (value === old) changes.moved[key] = next;
    changes.moved[old] = next;
    for (const [id, root] of Object.entries(changes.placed)) if (root === old) changes.placed[id] = next;
    // The folder is there now, whatever was once moved away from that path.
    delete changes.moved[next];
  });

/** One conversation now belongs to another project. */
export const placeConversation = (sessionId: string, root: string): Promise<void> => change((changes) => void (changes.placed[sessionId] = bare(root)));

const AT_WORK: ReadonlySet<RunIndexRecord['state']> = new Set(['working', 'queued', 'blocked']);

/** The runs as the list shows them: each under its conversation's name, which is the one the person gave it or else what it was first asked. A removed conversation is back once it works again: nothing runs on this Mac out of sight. */
export async function asListed(runs: readonly RunIndexRecord[]): Promise<RunIndexRecord[]> {
  const { removed, titles, named, moved, placed, takenBack } = await read();
  const first = new Map<string, RunIndexRecord>();
  // A conversation that went back to its very start still has its place in the list.
  const stays = new Set(runs.filter((run) => !takenBack[run.runId]).map((run) => run.sessionId));
  for (const run of runs) if (run.startedAt < (first.get(run.sessionId)?.startedAt ?? Infinity)) first.set(run.sessionId, run);
  return runs
    .filter((run) => !takenBack[run.runId] || !stays.has(run.sessionId))
    .filter((run) => AT_WORK.has(run.state) || !(run.startedAt <= (removed[run.sessionId] ?? 0)))
    .map((run) => {
      const root = placed[run.sessionId] ?? moved[bare(run.projectRoot)];
      const opened = first.get(run.sessionId)!;
      const title = titles[run.sessionId] ?? named[run.sessionId] ?? titleOf(opened.request ?? opened.title);
      return { ...run, title, ...(root ? { projectRoot: root, projectName: path.basename(root) } : {}) };
    });
}
