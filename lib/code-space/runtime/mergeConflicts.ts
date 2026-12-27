import { spawnSync } from 'node:child_process';
import { hardenGitArgs, HARDENED_GIT_ENV } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';

/**
 * Files that `base` and `head` both changed where git cannot merge them. Reads the local clone only (no network); both refs
 * must already be there, or the answer is empty. Nothing is changed in the folder.
 */
export function mergeConflictFiles(cwd: string, base: string, head: string): string[] {
  const run = spawnSync('git', hardenGitArgs(['-C', cwd, 'merge-tree', '--write-tree', '--name-only', '--no-messages', base, head]), {
    encoding: 'utf8',
    env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV),
  });
  // Exit 1 means conflicts; the first line is the result tree, then one conflicted file a line.
  if (run.status !== 1) return [];
  return (run.stdout ?? '').split('\n').slice(1).map((line) => line.trim()).filter(Boolean);
}
