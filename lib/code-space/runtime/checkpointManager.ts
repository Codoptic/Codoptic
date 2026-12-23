import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRealPathInside } from './filePaths';
import { guardPath } from '@/lib/security/pathGuard';

export interface CheckpointFileSnapshot {
  path: string;
  content: string | null;
  existed: boolean;
}

export interface FileCheckpoint {
  id: string;
  projectId: string;
  runId?: string;
  reason: string;
  snapshotRef: string;
  files: CheckpointFileSnapshot[];
  createdAt: number;
  /** Resolved project root the snapshot was taken from; restore refuses any other root. */
  projectRoot?: string;
}

/**
 * The only directory checkpoint snapshots are written to or read from. It sits in the Code Space state folder, not in
 * the operating system's temporary folder, which the OS may purge and so break undo (audit durability F12). The
 * leading underscore cannot collide with a project folder name, which only has letters, digits and hyphens.
 */
export function checkpointDir(): string {
  const base = process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects');
  return path.join(base, '_checkpoints');
}

/** Newest checkpoints kept. Older ones are removed when a new one is written. Set CODE_SPACE_CHECKPOINT_KEEP to change it. */
export function checkpointKeepCount(): number {
  const parsed = Number(process.env.CODE_SPACE_CHECKPOINT_KEEP);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 200;
}

/** Removes the oldest snapshot files beyond the keep count. Returns how many were removed. */
export async function pruneCheckpoints(dir: string, keep: number = checkpointKeepCount()): Promise<number> {
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((name) => name.endsWith('.json'));
  } catch {
    return 0;
  }
  if (names.length <= keep) return 0;
  const aged = await Promise.all(
    // Another writer may have removed the file since it was listed: it counts as the oldest, and removing it again is harmless.
    names.map(async (name) => ({ name, mtime: await fs.stat(path.join(dir, name)).then((stat) => stat.mtimeMs, () => 0) })),
  );
  aged.sort((a, b) => b.mtime - a.mtime);
  const stale = aged.slice(keep);
  await Promise.all(stale.map((entry) => fs.rm(path.join(dir, entry.name), { force: true })));
  return stale.length;
}

function resolveInside(root: string, relativePath: string): string {
  const target = path.resolve(root, relativePath);
  // A snapshot entry may never name the project root itself: restore of a "did not exist"
  // entry deletes the target, so "" or "src/.." would otherwise wipe the project.
  if (target === root || !target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Checkpoint path escapes project root: ${relativePath}`);
  }
  return target;
}

export async function createFileCheckpoint({
  projectId,
  projectRoot,
  runId,
  reason,
  files,
  createdAt = Date.now(),
}: {
  projectId: string;
  projectRoot: string;
  runId?: string;
  reason: string;
  files: string[];
  createdAt?: number;
}): Promise<FileCheckpoint> {
  const guarded = guardPath(projectRoot);
  if (!guarded.ok) {
    throw new Error(guarded.reason ?? 'Invalid project root');
  }

  const snapshots: CheckpointFileSnapshot[] = [];
  for (const file of files) {
    const target = resolveInside(guarded.resolved, file);
    try {
      snapshots.push({ path: file, content: await fs.readFile(target, 'utf8'), existed: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') throw error;
      snapshots.push({ path: file, content: null, existed: false });
    }
  }

  const checkpoint: FileCheckpoint = {
    id: `checkpoint:${createdAt}:${Math.random().toString(36).slice(2, 10)}`,
    projectId,
    runId,
    reason,
    snapshotRef: '',
    files: snapshots,
    createdAt,
    projectRoot: guarded.resolved,
  };
  const dir = checkpointDir();
  // Snapshots hold full pre-edit file contents: keep the folder and files private to this user.
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  checkpoint.snapshotRef = path.join(dir, `${checkpoint.id.replace(/[:/]/g, '-')}.json`);
  await fs.writeFile(checkpoint.snapshotRef, JSON.stringify(checkpoint, null, 2), { encoding: 'utf8', mode: 0o600 });
  await pruneCheckpoints(dir);
  return checkpoint;
}

/**
 * Persist a checkpoint from explicit file snapshots rather than reading current
 * disk state. The Code loop uses this to capture each touched file's *original*
 * content (before any edit) so a single run-level checkpoint can revert all
 * changes at once.
 */
export async function createCheckpointFromSnapshots({
  projectId,
  projectRoot,
  runId,
  reason,
  snapshots,
  createdAt = Date.now(),
}: {
  projectId: string;
  projectRoot: string;
  runId?: string;
  reason: string;
  snapshots: CheckpointFileSnapshot[];
  createdAt?: number;
}): Promise<FileCheckpoint> {
  const guarded = guardPath(projectRoot);
  if (!guarded.ok) throw new Error(guarded.reason ?? 'Invalid project root');
  const checkpoint: FileCheckpoint = {
    id: `checkpoint:${createdAt}:${Math.random().toString(36).slice(2, 10)}`,
    projectId,
    runId,
    reason,
    snapshotRef: '',
    files: snapshots,
    createdAt,
    projectRoot: guarded.resolved,
  };
  const dir = checkpointDir();
  // Snapshots hold full pre-edit file contents: keep the folder and files private to this user.
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  checkpoint.snapshotRef = path.join(dir, `${checkpoint.id.replace(/[:/]/g, '-')}.json`);
  await fs.writeFile(checkpoint.snapshotRef, JSON.stringify(checkpoint, null, 2), { encoding: 'utf8', mode: 0o600 });
  await pruneCheckpoints(dir);
  return checkpoint;
}

/** Load a persisted checkpoint snapshot from disk. */
export async function loadFileCheckpoint(snapshotRef: string): Promise<FileCheckpoint> {
  // Root Cause vs Logic: callers passed a client-supplied ref straight to readFile, so any JSON
  // file on disk could be "restored" into a project. Only snapshot files in checkpointDir() load.
  const dir = path.resolve(checkpointDir());
  const ref = path.resolve(snapshotRef);
  if (path.dirname(ref) !== dir || !/^checkpoint-[\w-]+\.json$/.test(path.basename(ref))) {
    throw new Error('Checkpoint reference is not a Code Space snapshot.');
  }
  const parsed = JSON.parse(await fs.readFile(ref, 'utf8')) as FileCheckpoint;
  if (!parsed || !Array.isArray(parsed.files)) throw new Error('Checkpoint snapshot is malformed.');
  return parsed;
}

/**
 * Rewind every file captured by a checkpoint back to its snapshot. Files that did
 * not exist when the snapshot was taken are removed. Returns the affected paths.
 */
export async function restoreFileCheckpoint(projectRoot: string, checkpoint: FileCheckpoint): Promise<string[]> {
  const guarded = guardPath(projectRoot);
  if (!guarded.ok) throw new Error(guarded.reason ?? 'Invalid project root');
  if (checkpoint.projectRoot && path.resolve(checkpoint.projectRoot) !== guarded.resolved) {
    throw new Error('Checkpoint belongs to a different project root.');
  }
  // Validate every target before touching disk so a bad entry cannot leave a half-restore.
  const targets = checkpoint.files.map((file) => resolveInside(guarded.resolved, file.path));
  // Lexical containment is not enough: `ln -s ~/.zshrc src/app.ts` would make a restore write outside the root.
  for (const target of targets) {
    if (!(await isRealPathInside(guarded.resolved, target))) {
      throw new Error(`Checkpoint target resolves outside the project root (symlink): ${path.relative(guarded.resolved, target)}`);
    }
  }
  // Snapshot what is on disk now, so a restore is itself reversible (audit PA-3). Failing to take it stops the
  // restore: overwriting content nobody saved is the thing this guards against.
  await createFileCheckpoint({
    projectId: checkpoint.projectId,
    projectRoot: guarded.resolved,
    runId: checkpoint.runId,
    reason: `before restoring ${checkpoint.id}`,
    files: checkpoint.files.map((file) => file.path),
  });
  for (const [index, file] of checkpoint.files.entries()) {
    const target = targets[index]!;
    if (!file.existed) {
      await fs.rm(target, { force: true });
      continue;
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file.content ?? '', 'utf8');
  }
  return checkpoint.files.map((file) => file.path);
}
