import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { processShared } from '@/lib/processShared';
import { writeFileAtomic } from './atomicWrite';
import type { RunIndexRecord } from './runIndex';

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
  moved: z.record(z.string(), z.string()),
  /** Conversations put under another project, by id. */
  placed: z.record(z.string(), z.string()).default({}),
});
type Changes = z.infer<typeof Changes>;

/** More than the run records kept, so an entry outlives the runs it speaks of. */
const KEPT = 2_000;
const bare = (root: string) => root.replace(/\/+$/, '');
const file = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_conversations', 'list.json');

async function read(): Promise<Changes> {
  const none: Changes = { version: 1, removed: {}, titles: {}, moved: {}, placed: {} };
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
    for (const key of ['removed', 'titles', 'moved', 'placed'] as const) changes[key] = Object.fromEntries(Object.entries(changes[key]).slice(-KEPT)) as never;
    await writeFileAtomic(file(), JSON.stringify(changes), 0o600);
  });
  line.last = mine.catch(() => undefined);
  return mine;
}

export const removeConversations = (sessionIds: readonly string[], now = Date.now()): Promise<void> =>
  change((changes) => {
    for (const id of sessionIds) {
      delete changes.removed[id];
      changes.removed[id] = now;
      delete changes.titles[id];
    }
  });

export const renameConversation = (sessionId: string, title: string): Promise<void> => change((changes) => void (changes.titles[sessionId] = title));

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

/** The runs as the list shows them. A removed conversation is back once it works again: nothing runs on this Mac out of sight. */
export async function asListed(runs: readonly RunIndexRecord[]): Promise<RunIndexRecord[]> {
  const { removed, titles, moved, placed } = await read();
  return runs
    .filter((run) => AT_WORK.has(run.state) || !(run.startedAt <= (removed[run.sessionId] ?? 0)))
    .map((run) => {
      const root = placed[run.sessionId] ?? moved[bare(run.projectRoot)];
      const title = titles[run.sessionId];
      return { ...run, ...(title ? { title } : {}), ...(root ? { projectRoot: root, projectName: path.basename(root) } : {}) };
    });
}
