/**
 * How much memory this Mac could give a clip now. A clip needs about 25 GB. With less, macOS moves memory to the disk and a clip of
 * six minutes took more than ten (31 Dec 2026), so the person is told why it is slow and what helps. It is never refused for this.
 */
import { execFile } from 'node:child_process';

/** Below this the clip is said to be slow. A little under what a clip uses, since macOS can squeeze some of it. */
export const CLIP_WANTS_GB = 22;
export const MEMORY_LOW = 'Memory is low, so this is slow. Closing other apps helps.';

/** Reads vm_stat's words: the free, inactive, speculative and purgeable pages, in GB. Null when they cannot be read. */
export function availableGb(vmStat: string): number | null {
  const page = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  const pages = ['free', 'inactive', 'speculative', 'purgeable'].map((name) => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(vmStat)?.[1]));
  if (!page || !Number.isFinite(pages[0])) return null;
  return (pages.reduce((n, v) => n + (Number.isFinite(v) ? v : 0), 0) * page) / 1024 ** 3;
}

/** The memory available now, or null when it cannot be read. */
export function availableMemoryGb(): Promise<number | null> {
  return new Promise((resolve) => {
    execFile('/usr/bin/vm_stat', { timeout: 3_000 }, (error, stdout) => resolve(error ? null : availableGb(stdout)));
  });
}
