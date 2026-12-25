import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isRealPathInside } from './filePaths';
import { processShared } from '@/lib/processShared';

export interface RewindSnapshot {
  id: string;
  runId: string;
  createdAt: number;
  files: Record<string, string>;
  conversationDigest: string;
}

const snapshots = processShared('rewindStore.snapshots', () => new Map<string, RewindSnapshot[]>());
/** Snapshots kept per run; each holds full file contents, so the list is bounded (audit rewind retention). */
const MAX_REWINDS_PER_RUN = 20;

export function recordRewindSnapshot(snapshot: RewindSnapshot): void {
  const list = snapshots.get(snapshot.runId) ?? [];
  list.push(snapshot);
  if (list.length > MAX_REWINDS_PER_RUN) list.splice(0, list.length - MAX_REWINDS_PER_RUN);
  snapshots.set(snapshot.runId, list);
}

export function latestRewind(runId: string): RewindSnapshot | undefined {
  return snapshots.get(runId)?.at(-1);
}

export function listRewinds(runId: string): RewindSnapshot[] {
  return [...(snapshots.get(runId) ?? [])];
}

/**
 * Writes a snapshot back. Every entry is checked before the first write, so a bad entry cannot leave a half restore:
 * it must resolve inside the project root, and a symlink may not carry it out (audit rewind containment).
 */
export async function restoreRewindFiles(root: string, snapshot: RewindSnapshot): Promise<string[]> {
  const resolvedRoot = path.resolve(root);
  const targets = Object.entries(snapshot.files).map(([relative, content]) => {
    const absolute = path.resolve(resolvedRoot, relative);
    if (absolute === resolvedRoot || !absolute.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw new Error(`Rewind path escapes the project root: ${relative}`);
    }
    return { relative, absolute, content };
  });
  for (const target of targets) {
    if (!(await isRealPathInside(resolvedRoot, target.absolute))) {
      throw new Error(`Rewind target resolves outside the project root (symlink): ${target.relative}`);
    }
  }
  const restored: string[] = [];
  for (const target of targets) {
    await fs.mkdir(path.dirname(target.absolute), { recursive: true });
    await fs.writeFile(target.absolute, target.content, 'utf8');
    restored.push(target.relative);
  }
  return restored;
}
