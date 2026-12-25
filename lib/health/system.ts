import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CodeSpaceStoreError, type CodeSpaceStoreStatus } from '@/lib/code-space/runtime/serverStore';
import type { SandboxStatus } from '@/lib/code-space/runtime/sandboxRuntime';
import type { HealthResult } from './types';

/** Node 22.13 and 23.4 are the first releases where node:sqlite runs without a flag. */
export function nodeSupportsSqlite(version: string): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, '').split('.').map(Number);
  return major > 23 || (major === 23 && minor >= 4) || (major === 22 && minor >= 13);
}

export function checkNodeVersion(version: string = process.versions.node): HealthResult {
  const base = { id: 'node', name: 'Node.js version' };
  if (nodeSupportsSqlite(version)) {
    return { ...base, status: 'ok', found: `Node ${version}. The built-in database is available.`, fix: null };
  }
  return {
    ...base,
    status: 'failed',
    found: `Node ${version}. The run store uses the database built into Node, which needs Node 22.13 or newer.`,
    fix: 'Install Node 22.13 or newer, then start Codoptic again.',
  };
}

export interface StorageDeps {
  /** Reads the run store. Throws a CodeSpaceStoreError when it cannot. */
  readStore: () => Promise<unknown>;
  status: () => CodeSpaceStoreStatus;
  /** A folder the check may write a temporary file into. */
  folder: string;
}

const FIX_BY_CODE: Record<string, string> = {
  disk_full: 'Free some disk space, then run the check again.',
  no_permission: 'Give your user write access to the Codoptic cache folder, then run the check again.',
  corrupt: 'Restart Codoptic. The damaged file is kept aside and a new store is started.',
  busy: 'Close other Codoptic windows, wait a moment, then run the check again.',
  newer_schema: 'Update Codoptic to a version that can open this store.',
};

/** The run store can be read and written, and its file is not waiting on an old-file copy. */
export async function checkStorage(deps: StorageDeps): Promise<HealthResult> {
  const base = { id: 'storage', name: 'Run storage' };
  try {
    await deps.readStore();
    const probe = path.join(deps.folder, `.doctor-${process.pid}-${Date.now()}.tmp`);
    await fs.writeFile(probe, 'ok');
    await fs.rm(probe, { force: true });
    const status = deps.status();
    if (status.backend === 'legacy-json') {
      return {
        ...base,
        status: 'warning',
        found: status.notice ?? 'The run store is using the old JSON file.',
        fix: 'Fix the old run file or its folder, then restart Codoptic so the copy can run again.',
      };
    }
    return { ...base, status: 'ok', found: 'The run store opens and the folder accepts writes.', fix: null };
  } catch (error) {
    const code = error instanceof CodeSpaceStoreError ? error.code : undefined;
    const found = error instanceof Error ? error.message : 'The run store could not be checked.';
    return { ...base, status: 'failed', found, fix: (code && FIX_BY_CODE[code]) || 'Restart Codoptic and run the check again.' };
  }
}

export interface GitDeps {
  version: () => Promise<string>;
}

export function gitVersion(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['--version'], { timeout: 5_000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
}

export async function checkGit(deps: GitDeps = { version: gitVersion }): Promise<HealthResult> {
  const base = { id: 'git', name: 'Git' };
  try {
    const found = await deps.version();
    return { ...base, status: 'ok', found: `${found} is installed.`, fix: null };
  } catch {
    return {
      ...base,
      status: 'failed',
      found: 'Git was not found. Codoptic uses it to track changes and to make checkpoints.',
      fix: 'Install Git. On a Mac, run xcode-select --install in Terminal, then start Codoptic again.',
    };
  }
}

export function checkSandbox(status: SandboxStatus): HealthResult {
  const base = { id: 'sandbox', name: 'Shell sandbox' };
  if (status.active) return { ...base, status: 'ok', found: status.summary, fix: null };
  return {
    ...base,
    status: 'warning',
    found: status.summary,
    fix: status.mode === 'off'
      ? 'Remove CODE_SPACE_SANDBOX=off from .env.local to turn the sandbox back on.'
      : 'On Linux, install bubblewrap (the bwrap package). On a Mac, run Codoptic outside any other sandbox.',
  };
}

const GIB = 1024 ** 3;

export interface DiskDeps {
  /** Bytes free for an unprivileged user on the disk holding `folder`. */
  freeBytes: (folder: string) => Promise<number>;
  folder: string;
}

export async function statfsFreeBytes(folder: string): Promise<number> {
  const stats = await fs.statfs(folder);
  return Number(stats.bavail) * Number(stats.bsize);
}

export async function checkDisk(deps: DiskDeps = { freeBytes: statfsFreeBytes, folder: process.cwd() }): Promise<HealthResult> {
  const base = { id: 'disk', name: 'Disk space' };
  let free: number;
  try {
    free = await deps.freeBytes(deps.folder);
  } catch {
    return { ...base, status: 'warning', found: 'The free disk space could not be read.', fix: 'Check the disk in Finder or with df, then run the check again.' };
  }
  const found = `${(free / GIB).toFixed(1)} GB free on the disk holding Codoptic's files.`;
  if (free < GIB / 2) {
    return { ...base, status: 'failed', found, fix: 'Free at least 2 GB before starting a long run, since runs write checkpoints and logs.' };
  }
  if (free < 2 * GIB) {
    return { ...base, status: 'warning', found, fix: 'Free some disk space. Long runs write checkpoints and logs.' };
  }
  return { ...base, status: 'ok', found, fix: null };
}
