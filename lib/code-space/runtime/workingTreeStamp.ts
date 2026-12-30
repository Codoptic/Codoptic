import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { changedStateHash, type ChangeLedger } from './checkCache';

/** Files larger than this are told apart by size and time rather than read. */
const MAX_HASHED_BYTES = 1_000_000;
/** With more changed files than this, all of them are told apart by size and time. */
const MAX_HASHED_FILES = 1_000;

const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

function fileState(topLevel: string, file: string, read: boolean): string {
  try {
    const full = path.join(topLevel, file);
    const stat = statSync(full);
    if (stat.isDirectory()) return 'directory';
    if (!read || stat.size > MAX_HASHED_BYTES) return `large:${stat.size}:${stat.mtimeMs}`;
    return sha256(readFileSync(full));
  } catch {
    return 'missing';
  }
}

function git(args: string[], cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 10_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (error, stdout) =>
      resolve(error ? null : stdout),
    );
  });
}

/**
 * Stamp of the project's working tree: each changed or untracked path with the hash of what it holds now. It sees edits made
 * outside the run (an editor, another worktree), which the run's ledger does not. 'no-git' outside a repository.
 */
export async function workingTreeStamp(root: string): Promise<string> {
  const topLevel = (await git(['rev-parse', '--show-toplevel'], root))?.trim();
  if (!topLevel) return 'no-git';
  const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], topLevel);
  if (status === null) return 'no-git';
  // Porcelain paths are relative to the repository top, whatever folder the command runs in.
  // Untracked folders are listed file by file: an edit inside a new folder is an edit like any other.
  const entries = status.split('\0').filter(Boolean);
  const lines = entries.map((entry) => `${entry}\0${fileState(topLevel, entry.slice(3), entries.length <= MAX_HASHED_FILES)}`);
  return sha256(lines.join('\n'));
}

/** The state a check's result is keyed on: the run's own changes and the working tree outside them. */
export async function runStateKey(ledger: ChangeLedger, root: string): Promise<string> {
  return sha256(`${changedStateHash(ledger)}\0${await workingTreeStamp(root)}`);
}
