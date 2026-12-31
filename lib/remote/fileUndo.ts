import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStateBase } from '@/lib/code-space/projectStateDir';

/**
 * Copies kept so a change the phone made can be put back: the newest 200 changes, and at most 200 MB. A removed item is moved here
 * (a rename on the same disk) rather than copied, so a big folder is not written twice.
 */
export const UNDO_MAX_CHANGES = 200;
export const UNDO_MAX_BYTES = 200 * 1024 * 1024;

/** How a change is put back. Paths are project-relative. `after` is the fingerprint the change left, which must still be there. */
export type UndoStep =
  | { op: 'restore'; path: string; after: string }
  | { op: 'move_back'; from: string; to: string; after: string }
  | { op: 'put_back'; to: string }
  | { op: 'remove'; path: string; after: string };

export interface UndoRecord { id: string; root: string; at: number; bytes: number; step: UndoStep }

const undoRoot = () => path.join(projectStateBase(), 'file-undo');
/** The folder that holds one change's copies. */
export const undoDir = (id: string): string => path.join(undoRoot(), id);

/** The stamp a change leaves on a path: size and time for a file, the names inside for a folder. Cheap even for a large file. */
export async function fingerprintOf(absolute: string): Promise<string> {
  const info = await fs.lstat(absolute);
  if (!info.isDirectory()) return `file:${info.size}:${info.mtimeMs}`;
  const names = (await fs.readdir(absolute)).sort().join('\n');
  return `dir:${createHash('sha256').update(names).digest('hex')}`;
}

async function sizeOf(absolute: string): Promise<number> {
  const info = await fs.lstat(absolute).catch(() => null);
  if (!info) return 0;
  if (!info.isDirectory()) return info.size;
  let total = 0;
  for (const name of await fs.readdir(absolute)) total += await sizeOf(path.join(absolute, name));
  return total;
}

/** Moves an item; across disks it is copied and then removed. */
export async function moveItem(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await fs.cp(from, to, { recursive: true, errorOnExist: true, preserveTimestamps: true });
    await fs.rm(from, { recursive: true, force: false });
  }
}

/** The time of the last change recorded here. Two changes in one millisecond keep their order, so the newest is always the one kept. */
let lastAt = 0;

/**
 * Records a change. The record is written before `place` moves or copies anything in, so a failure never leaves a copy that has
 * no record, and a failed copy is removed while the original is still in place.
 */
export async function recordUndo(project: string, step: UndoStep, place?: (dir: string) => Promise<void>): Promise<string> {
  const id = randomUUID();
  const dir = undoDir(id);
  const at = (lastAt = Math.max(Date.now(), lastAt + 1));
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const write = (bytes: number) => fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ id, root: project, at, bytes, step } satisfies UndoRecord), { mode: 0o600 });
  try {
    await write(0);
    await place?.(dir);
    await write(await sizeOf(dir));
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  await pruneUndo();
  return id;
}

/** Puts a removed item aside with no way back, when an undo removes what it made. The copy is kept only until the limit drops it. */
export async function setAside(absolute: string): Promise<void> {
  const dir = undoDir(randomUUID());
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await moveItem(absolute, path.join(dir, 'item'));
}

export async function readUndo(id: string): Promise<UndoRecord | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(undoDir(id), 'meta.json'), 'utf8')) as UndoRecord;
  } catch {
    return null;
  }
}

export async function forgetUndo(id: string): Promise<void> {
  await fs.rm(undoDir(id), { recursive: true, force: true }).catch(() => undefined);
}

/** Keeps the newest changes within both limits. The newest one is always kept, however large. Folders without a record go first. */
export async function pruneUndo(): Promise<void> {
  const names = await fs.readdir(undoRoot()).catch(() => [] as string[]);
  const entries: Array<{ dir: string; at: number; bytes: number }> = [];
  for (const name of names) {
    const record = await readUndo(name);
    entries.push({ dir: path.join(undoRoot(), name), at: record?.at ?? 0, bytes: record?.bytes ?? 0 });
  }
  entries.sort((a, b) => b.at - a.at);
  let total = 0;
  const dropped = entries.filter((entry, index) => {
    total += entry.bytes;
    return index > 0 && (index >= UNDO_MAX_CHANGES || total > UNDO_MAX_BYTES);
  });
  // Waited for: a caller that returns while copies are still being removed reads a change that is about to go.
  await Promise.all(dropped.map((entry) => fs.rm(entry.dir, { recursive: true, force: true }).catch(() => undefined)));
}
