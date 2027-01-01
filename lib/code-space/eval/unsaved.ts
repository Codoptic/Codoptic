import { spawnSync } from 'node:child_process';
import { EVAL_DIR } from './caseStore';

/**
 * B8: a comparison copy is the last commit, so the person's unsaved changes are not in it. These read what is unsaved, excluding
 * the saved examples themselves, and give the tracked part as a patch that can be applied to a copy.
 */
const PATHSPEC = ['--', '.', `:(exclude)${EVAL_DIR}`];

export interface UnsavedChanges {
  tracked: string[];
  untracked: string[];
}

export function unsavedChanges(root: string): UnsavedChanges {
  const listed = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all', ...PATHSPEC], { cwd: root, encoding: 'utf8' });
  const tracked: string[] = [];
  const untracked: string[] = [];
  if (listed.status !== 0) return { tracked, untracked };
  const entries = (listed.stdout ?? '').split('\0').filter(Boolean);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const status = entry.slice(0, 2);
    const file = entry.slice(3);
    // A rename or copy is followed by its old name, which is not a path of its own.
    if (status[0] === 'R' || status[0] === 'C') index += 1;
    if (status === '??') untracked.push(file);
    else tracked.push(file);
  }
  return { tracked, untracked };
}

/** The tracked part of the unsaved changes as one patch, or '' when there is none. */
export function unsavedPatch(root: string): string {
  const diff = spawnSync('git', ['diff', '--binary', 'HEAD', ...PATHSPEC], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return diff.status === 0 ? diff.stdout ?? '' : '';
}
