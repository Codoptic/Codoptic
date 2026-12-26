import { processShared } from '@/lib/processShared';
import type { LedgerEntry } from './tools/context';

/**
 * Who is working in a project. Any number of runs share it, as conversations do in Claude Code; putting files back, switching
 * branch or bringing in a comparison needs it alone, because each changes files under whoever is working.
 */
interface Holder {
  alone: boolean;
  /** What a run has changed so far, so another run's shell command is not credited with it. */
  ledger?: ReadonlyMap<string, LedgerEntry>;
}
const projects = processShared('workspaceLock.holders', () => new Map<string, Map<string, Holder>>());

function normalizeRoot(root: string): string {
  return root.replace(/\\/g, '/').replace(/\/+$/, '');
}

export function acquireWorkspaceLock(root: string, holder: string, options: { alone?: boolean } = {}): void {
  const key = normalizeRoot(root);
  const holders = projects.get(key) ?? new Map<string, Holder>();
  const others = [...holders].filter(([id]) => id !== holder);
  if (options.alone && others.length) throw new Error('An agent is already working in this project. Wait until it has finished, or stop that run first.');
  if (others.some(([, item]) => item.alone)) throw new Error('Files in this project are being put back or its branch is changing. Try again in a moment.');
  holders.set(holder, { ...holders.get(holder), alone: options.alone === true });
  projects.set(key, holders);
}

export function releaseWorkspaceLock(root: string, holder: string): void {
  const key = normalizeRoot(root);
  const holders = projects.get(key);
  if (holders?.delete(holder) && !holders.size) projects.delete(key);
}

/** Someone working in the project, other than `except`. */
export function workspaceLockOwner(root: string, except?: string): string | undefined {
  return [...(projects.get(normalizeRoot(root))?.keys() ?? [])].find((id) => id !== except);
}

/** Shares what a run changes, for as long as it holds the project. */
export function shareRunChanges(root: string, runId: string, ledger: ReadonlyMap<string, LedgerEntry>): void {
  const holder = projects.get(normalizeRoot(root))?.get(runId);
  if (holder) holder.ledger = ledger;
}

/** True when the file is exactly as another run working here left it, so the change is that run's. */
export function changedByAnotherRun(root: string, own: ReadonlyMap<string, LedgerEntry>, file: string, now: string | null): boolean {
  for (const { ledger } of projects.get(normalizeRoot(root))?.values() ?? []) {
    const entry = ledger && ledger !== own ? ledger.get(file) : undefined;
    if (entry && (entry.deleted ? now === null : now === entry.afterContent)) return true;
  }
  return false;
}

export const WORKSPACE_BUSY_MESSAGE = 'Another run is changing this project right now. Stop it first, then restore.';

/** Runs `restore` while holding the project alone, or returns null when a run holds it. Nothing awaits between the check and the lock. */
export async function whileHoldingWorkspace<T>(root: string, holder: string, restore: () => Promise<T>): Promise<{ result: T } | null> {
  if (workspaceLockOwner(root) !== undefined) return null;
  acquireWorkspaceLock(root, holder, { alone: true });
  try {
    return { result: await restore() };
  } finally {
    releaseWorkspaceLock(root, holder);
  }
}
