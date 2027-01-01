import path from 'node:path';
import { processShared } from '@/lib/processShared';

/**
 * The files a helper is writing, by project folder, for every run that works in that folder. Two runs writing one file
 * overwrote each other (audit F2) because a writer's ownership was only known to its own run. A claim is held from the
 * helper's start until it ends; the owner releases it in a finally, and a process that dies takes its claims with it.
 */
export interface FileClaim {
  /** The helper's key: its run and its id. */
  holder: string;
  /** What another agent is told about it: who is on the file. */
  label: string;
}

const claims = processShared('fileClaims.byFolder', () => new Map<string, Map<string, FileClaim>>());
const wakers = processShared('fileClaims.wakers', () => new Set<() => void>());
/** A helper waiting for a file another helper holds: which file, who holds it, and since when. By folder, then by the waiter. */
const waits = processShared('fileClaims.waits', () => new Map<string, Map<string, FileWait>>());

export interface FileWait {
  /** The file the waiter is waiting for. */
  file: string;
  /** The holder's key (its run and its id), and what is told about it. */
  holder: string;
  heldBy: string;
  since: number;
}

const folderOf = (root: string) => path.resolve(root);

/** What `waiter` is waiting for in this folder, or undefined when it is not waiting. */
export function waitingFor(root: string, waiter: string): FileWait | undefined {
  return waits.get(folderOf(root))?.get(waiter);
}

function setWait(folder: string, waiter: string, wait: FileWait | undefined): void {
  const held = waits.get(folder) ?? new Map<string, FileWait>();
  if (wait) held.set(waiter, wait);
  else held.delete(waiter);
  if (held.size) waits.set(folder, held);
  else waits.delete(folder);
}

/** The claim on `file` by a helper other than `holder` (pass undefined for an agent that holds nothing), or undefined. */
export function claimedElsewhere(root: string, file: string, holder?: string): FileClaim | undefined {
  const claim = claims.get(folderOf(root))?.get(file);
  return claim && claim.holder !== holder ? claim : undefined;
}

/** Holds `files` for `holder`, waiting while another helper holds any of them. False when `signal` ends the wait first. */
export async function claimFiles(root: string, holder: string, label: string, files: readonly string[], signal?: AbortSignal): Promise<boolean> {
  const folder = folderOf(root);
  let since: number | undefined;
  for (;;) {
    if (signal?.aborted) {
      setWait(folder, holder, undefined);
      return false;
    }
    const blocked = files.map((file) => ({ file, claim: claimedElsewhere(root, file, holder) })).find((item) => item.claim);
    if (!blocked) break;
    // The wait says whom it waits for and since when; it is kept until the claim is won or the wait ends.
    since ??= Date.now();
    setWait(folder, holder, { file: blocked.file, holder: blocked.claim!.holder, heldBy: blocked.claim!.label, since });
    await new Promise<void>((resolve) => {
      const wake = () => {
        wakers.delete(wake);
        signal?.removeEventListener('abort', wake);
        resolve();
      };
      wakers.add(wake);
      signal?.addEventListener('abort', wake, { once: true });
    });
  }
  // Nothing awaits between the check above and this write, so no other helper can claim the same files in between.
  setWait(folder, holder, undefined);
  const held = claims.get(folder) ?? new Map<string, FileClaim>();
  for (const file of files) held.set(file, { holder, label });
  claims.set(folder, held);
  return true;
}

/** Gives back every file `holder` claimed in this folder, and wakes the helpers waiting for them. */
export function releaseFiles(root: string, holder: string): void {
  const folder = folderOf(root);
  const held = claims.get(folder);
  if (!held) return;
  let released = false;
  for (const [file, claim] of held) {
    if (claim.holder !== holder) continue;
    held.delete(file);
    released = true;
  }
  if (!held.size) claims.delete(folder);
  if (released) for (const wake of [...wakers]) wake();
}

/** Every file claimed in this folder, with who holds it. */
export function claimsIn(root: string): Array<FileClaim & { file: string }> {
  return [...(claims.get(folderOf(root))?.entries() ?? [])].map(([file, claim]) => ({ file, ...claim }));
}
