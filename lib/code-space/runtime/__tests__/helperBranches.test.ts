import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pruneMergedHelperBranches } from '../worktreeManager';

// QA C-8: a helper's work is saved on a codoptic/helper-* branch for the parent to merge. Once merged, the branch is only
// clutter, and nothing deleted it. An unmerged branch holds work, so it is never touched.

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
const branches = () => git('branch', '--format=%(refname:short)').split('\n').filter(Boolean);

beforeEach(async () => {
  repo = await mkdtemp(path.join(os.tmpdir(), 'helper-branches-'));
  git('init', '-q', '-b', 'main');
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('pruneMergedHelperBranches', () => {
  it('deletes helper branches already merged into HEAD, keeps the unmerged one and every other branch', async () => {
    git('branch', 'codoptic/helper-merged');
    git('checkout', '-q', '-b', 'codoptic/helper-open');
    await writeFile(path.join(repo, 'b.txt'), 'b\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'helper work');
    git('checkout', '-q', 'main');
    git('branch', 'feature/mine');
    const removed = pruneMergedHelperBranches(repo);
    expect(removed).toEqual(['codoptic/helper-merged']);
    expect(branches().sort()).toEqual(['codoptic/helper-open', 'feature/mine', 'main']);
  });

  it('never throws: not a repository, or nothing to do', async () => {
    expect(pruneMergedHelperBranches(os.tmpdir())).toEqual([]);
    expect(pruneMergedHelperBranches(repo)).toEqual([]);
  });

  it('never deletes the branch that is checked out', async () => {
    git('checkout', '-q', '-b', 'codoptic/helper-current');
    expect(pruneMergedHelperBranches(repo)).toEqual([]);
    expect(branches()).toContain('codoptic/helper-current');
  });
});
