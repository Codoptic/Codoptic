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

const folderOf = (root: string) => path.resolve(root);

/** The claim on `file` by a helper other than `holder` (pass undefined for an agent that holds nothing), or undefined. */
export function claimedElsewhere(root: string, file: string, holder?: string): FileClaim | undefined {
  const claim = claims.get(folderOf(root))?.get(file);
  return claim && claim.holder !== holder ? claim : undefined;
}

/** Holds `files` for `holder`, waiting while another helper holds any of them. False when `signal` ends the wait first. */
export async function claimFiles(root: string, holder: string, label: string, files: readonly string[], signal?: AbortSignal): Promise<boolean> {
  const folder = folderOf(root);
  for (;;) {
    if (signal?.aborted) return false;
    if (!files.some((file) => claimedElsewhere(root, file, holder))) break;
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
