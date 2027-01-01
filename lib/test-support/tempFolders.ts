import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The temporary folder of each test file (vitest.setup.ts). Tests made thousands of folders in the system's temporary folder and
 * left them there, until the disk was full (1 Jan 2027). Now everything a test file puts in os.tmpdir() lands in one folder, which
 * goes when the file ends, also when a test failed. Its name holds the process id, so the folder of a run that was killed is
 * removed by a later run, and a run that is still going keeps its own. The name is short: a socket path ends at 104 characters.
 */
const OWN_NAME = /^codoptic-t(\d+)-\d+$/;
/** The system's temporary folder as it was before the first test file of this process changed TMPDIR. */
const BASE = 'CODOPTIC_TEST_TEMP_BASE';

let current: string | undefined;
let count = 0;

/** True only when the process is known to be gone. One we may not signal is still there. */
export function processGone(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function makeWritable(folder: string): void {
  if (!lstatSync(folder).isDirectory()) return;
  chmodSync(folder, 0o700);
  for (const entry of readdirSync(folder, { withFileTypes: true })) if (entry.isDirectory()) makeWritable(path.join(folder, entry.name));
}

/** Removes a folder of ours, with the read-only folders and locked files some tests make on purpose. False when something stays. */
export function removeFolder(folder: string): boolean {
  const unlock = () => { if (process.platform === 'darwin') execFileSync('/usr/bin/chflags', ['-R', 'nouchg', folder], { stdio: 'ignore' }); };
  for (const prepare of [() => undefined, () => makeWritable(folder), unlock]) {
    try {
      prepare();
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      return true;
    } catch {
      // The next step is tried; the last one leaves the folder to a later run.
    }
  }
  return false;
}

/** Removes the folders of runs that are gone. Only names this file makes, only real folders: never anything else that lies there. */
export function sweepLeftFolders(base: string): string[] {
  const removed: string[] = [];
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    const owner = entry.isDirectory() ? OWN_NAME.exec(entry.name) : null;
    if (owner && processGone(Number(owner[1])) && removeFolder(path.join(base, entry.name))) removed.push(entry.name);
  }
  return removed;
}

/** Gives the test file that starts a folder of its own, and points TMPDIR (so os.tmpdir() too) at it. */
export function startTestFolder(): string {
  const base = (process.env[BASE] ||= realpathSync(os.tmpdir()));
  sweepLeftFolders(base);
  count += 1;
  current = path.join(base, `codoptic-t${process.pid}-${count}`);
  mkdirSync(current, { mode: 0o700 });
  process.env.TMPDIR = current;
  return current;
}

/** Removes the folder of the test file that ends, and puts TMPDIR back. */
export function endTestFolder(): void {
  if (current) removeFolder(current);
  current = undefined;
  process.env.TMPDIR = process.env[BASE];
}
