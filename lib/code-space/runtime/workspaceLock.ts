import { processShared } from '@/lib/processShared';

const locks = processShared('workspaceLock.locks', () => new Map<string, { runId: string; paths: Set<string> }>());

function normalizeRoot(root: string): string {
  return root.replace(/\\/g, '/').replace(/\/+$/, '');
}

export function acquireWorkspaceLock(root: string, runId: string, paths: string[] = ['*']): void {
  const key = normalizeRoot(root);
  const existing = locks.get(key);
  if (existing && existing.runId !== runId) {
    throw new Error('An agent is already working in this project. Wait until it has finished, or stop that run first.');
  }
  locks.set(key, { runId, paths: new Set(paths) });
}

export function releaseWorkspaceLock(root: string, runId: string): void {
  const key = normalizeRoot(root);
  const existing = locks.get(key);
  if (existing?.runId === runId) locks.delete(key);
}

export function workspaceLockOwner(root: string): string | undefined {
  return locks.get(normalizeRoot(root))?.runId;
}

export function pathsOverlap(left: string[], right: string[]): boolean {
  if (left.includes('*') || right.includes('*')) return true;
  return left.some((path) => right.some((other) => path === other || path.startsWith(`${other}/`) || other.startsWith(`${path}/`)));
}

export const WORKSPACE_BUSY_MESSAGE = 'Another run is changing this project right now. Stop it first, then restore.';

/** Runs `restore` while holding the project, or returns null when a run holds it. Nothing awaits between the check and the lock. */
export async function whileHoldingWorkspace<T>(root: string, holder: string, restore: () => Promise<T>): Promise<{ result: T } | null> {
  if (workspaceLockOwner(root) !== undefined) return null;
  acquireWorkspaceLock(root, holder);
  try {
    return { result: await restore() };
  } finally {
    releaseWorkspaceLock(root, holder);
  }
}
