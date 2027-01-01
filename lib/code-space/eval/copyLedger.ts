import { promises as fs, rmSync } from 'node:fs';
import path from 'node:path';
import { projectStateBase } from '../projectStateDir';
import { removeWorktree, worktreePath } from '../runtime/worktreeManager';

/**
 * B11: every throwaway copy a comparison makes is written to this ledger first, and taken out when it is removed. A crash leaves
 * its entry behind. The next process start removes exactly the copies listed here, and no others: a worktree of another feature
 * is never named in this file, so it is never touched.
 */
type Entry = { kind: 'worktree'; projectRoot: string; id: string } | { kind: 'folder'; path: string };

const ledgerFile = () => path.join(projectStateBase(), 'eval-copies', 'ledger.json');
let queue: Promise<unknown> = Promise.resolve();

function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

async function read(): Promise<Entry[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(ledgerFile(), 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as Entry[]) : [];
  } catch {
    return [];
  }
}

async function write(entries: Entry[]): Promise<void> {
  const file = ledgerFile();
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(entries), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, file);
}

const same = (a: Entry, b: Entry) => JSON.stringify(a) === JSON.stringify(b);

export function recordCopy(entry: Entry): Promise<void> {
  return serial(async () => write([...(await read()).filter((item) => !same(item, entry)), entry]));
}

export function forgetCopy(entry: Entry): Promise<void> {
  return serial(async () => write((await read()).filter((item) => !same(item, entry))));
}

let swept = false;

/** Removes the copies a crashed process left in the ledger. Runs once per process, before any copy of this process is made. */
export function sweepLeftCopiesOnce(): Promise<number> {
  if (swept) return Promise.resolve(0);
  swept = true;
  return serial(async () => {
    const entries = await read();
    for (const entry of entries) {
      if (entry.kind === 'worktree') {
        removeWorktree(entry.projectRoot, entry.id);
        rmSync(worktreePath(entry.projectRoot, entry.id), { recursive: true, force: true });
      } else {
        rmSync(entry.path, { recursive: true, force: true });
      }
    }
    if (entries.length) await write([]);
    return entries.length;
  });
}

export type { Entry as CopyEntry };
