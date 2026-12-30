import { spawnSync } from 'node:child_process';
import { mergeBranch, type MergeOutcome } from '../branchMerge';
import { defaultChecks } from '../mergeConflictScreen';

/**
 * Brings the branches of a run's write steps into the project once the run has finished. Branches are merged one after
 * another, in workflow order, through the same merge the project already uses (a merge commit, refused on a dirty tree).
 * After each merge the project's own checks run on the changed files. A merge whose checks fail is undone, and that
 * branch is held with the reason. A branch that conflicts is held too. Nothing else is touched.
 */

export interface WorkBranch {
  node: string;
  branch: string;
  changedFiles: string[];
}

export interface HeldBranch {
  node: string;
  branch: string;
  reason: string;
}

export interface MergeEnd {
  merged: string[];
  held: HeldBranch[];
  /** Every file the merged branches changed, once each, for the run's Changes list. */
  files: string[];
  /** The merge commit each merged branch made, so undo reverts those exact commits. */
  commits: Array<{ node: string; branch: string; sha: string }>;
}

export interface MergeDeps {
  merge: (root: string, branch: string) => MergeOutcome;
  checks: (root: string, changed: string[]) => Promise<{ ok: boolean; output: string }>;
  head: (root: string) => string;
  /** True when the project has no uncommitted change at all. */
  clean: (root: string) => boolean;
  /** Puts HEAD back to a commit, but only if nothing uncommitted would be lost. */
  reset: (root: string, commit: string) => boolean;
}

function git(root: string, args: string[]) {
  return spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
}

export const defaultMergeDeps: MergeDeps = {
  merge: (root, branch) => mergeBranch(root, branch),
  checks: (root, changed) => defaultChecks(root, changed, { root }),
  head: (root) => (git(root, ['rev-parse', 'HEAD']).stdout ?? '').trim(),
  clean: (root) => (git(root, ['status', '--porcelain']).stdout ?? '').trim() === '',
  reset: (root, commit) => git(root, ['reset', '--keep', commit]).status === 0,
};

export async function mergeWorkBranches(root: string, works: WorkBranch[], deps: Partial<MergeDeps> = {}): Promise<MergeEnd> {
  const d: MergeDeps = { ...defaultMergeDeps, ...deps };
  const merged: string[] = [];
  const held: HeldBranch[] = [];
  const files = new Set<string>();
  const commits: MergeEnd['commits'] = [];
  // Set when a failed merge stayed in the project: later branches would be merged on top of a change that failed its checks.
  let leftIn: string | undefined;
  for (const work of works) {
    if (leftIn !== undefined) {
      held.push({ node: work.node, branch: work.branch, reason: `not merged: an earlier merge was left in the project (${leftIn}); undo it or commit it, then run again` });
      continue;
    }
    const before = d.head(root);
    const outcome = d.merge(root, work.branch);
    if (outcome.status === 'refused') {
      held.push({ node: work.node, branch: work.branch, reason: outcome.why });
      continue;
    }
    if (outcome.status === 'conflict') {
      const files = outcome.files.map((file) => file.path).join(', ');
      held.push({ node: work.node, branch: work.branch, reason: `conflicts in ${files}; the merge was not made` });
      continue;
    }
    // The commit the merge left. Only that commit is ours to take back.
    const madeHead = d.head(root);
    const changed = outcome.status === 'merged' ? outcome.files : work.changedFiles;
    const verdict = await d.checks(root, changed);
    if (verdict.ok) {
      merged.push(work.node);
      if (outcome.status === 'merged') commits.push({ node: work.node, branch: work.branch, sha: madeHead });
      for (const file of changed) files.add(file);
      continue;
    }
    // Undone only when HEAD is still the merge and the tree is clean. A commit the person made during the checks stays.
    const undone = d.head(root) === madeHead && d.clean(root) && d.reset(root, before);
    const reason = `the project's checks failed after this merge: ${verdict.output.split('\n').slice(0, 6).join(' ')}${undone ? ' (the merge was undone)' : ' (the merge is still in the project: the folder changed during the checks, so nothing was undone)'}`;
    held.push({ node: work.node, branch: work.branch, reason });
    if (!undone) leftIn = work.node;
  }
  return { merged, held, files: [...files], commits };
}
