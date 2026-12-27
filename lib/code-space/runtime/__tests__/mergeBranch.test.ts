import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeBranch } from '../branchMerge';
import { addWorktree } from '../worktreeManager';
import { copyFolders, keptCopies, sweepCopies } from '../worktreeCleanup';

// Real git in temp folders: a clean merge, a conflict stopped (both sides reported) or kept for the agent, a dirty tree refused,
// and copies swept only when merged or changed nothing.
let repo: string;
let stateDir: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const branchExists = (name: string) => git(repo, 'branch', '--list', name) !== '';

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'merge-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  repo = await mkdtemp(path.join(os.tmpdir(), 'merge-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(path.join(repo, 'shared.txt'), 'one\ntwo\nthree\n');
  await writeFile(path.join(repo, 'other.txt'), 'a\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
  delete process.env.CODOPTIC_STATE_DIR;
});

function branchWith(name: string, file: string, text: string, from = 'main') {
  git(repo, 'checkout', '-q', '-b', name, from);
  return { commit: async () => {
    await writeFile(path.join(repo, file), text);
    git(repo, 'commit', '-q', '-am', `${name} change`);
    git(repo, 'checkout', '-q', 'main');
  } };
}

describe('mergeBranch', () => {
  it('merges a clean branch with a merge commit', async () => {
    const work = branchWith('helper/clean', 'other.txt', 'b\n');
    await work.commit();
    const outcome = mergeBranch(repo, 'helper/clean');
    expect(outcome.status).toBe('merged');
    expect(git(repo, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length).toBe(3);
    expect(await readFile(path.join(repo, 'other.txt'), 'utf8')).toBe('b\n');
  });

  it('stops a conflict, reports both sides and leaves no merge open', async () => {
    const mine = branchWith('feature/a', 'shared.txt', 'one\nMINE\nthree\n');
    await mine.commit();
    const theirs = branchWith('feature/b', 'shared.txt', 'one\nTHEIRS\nthree\n');
    await theirs.commit();
    git(repo, 'merge', '-q', '--no-ff', 'feature/a', '-m', 'first');
    const outcome = mergeBranch(repo, 'feature/b');
    expect(outcome.status).toBe('conflict');
    if (outcome.status !== 'conflict') return;
    expect(outcome.kept).toBe(false);
    expect(outcome.files.map((file) => file.path)).toEqual(['shared.txt']);
    const block = outcome.files[0]!.blocks[0]!;
    expect(block.current).toContain('MINE');
    expect(block.incoming).toContain('THEIRS');
    expect(existsSync(path.join(repo, '.git', 'MERGE_HEAD'))).toBe(false);
  });

  it('keeps a conflicted merge open for the agent when resolve is true', async () => {
    const mine = branchWith('feature/c', 'shared.txt', 'one\nLEFT\nthree\n');
    await mine.commit();
    const theirs = branchWith('feature/d', 'shared.txt', 'one\nRIGHT\nthree\n');
    await theirs.commit();
    git(repo, 'merge', '-q', '--no-ff', 'feature/c', '-m', 'first');
    const outcome = mergeBranch(repo, 'feature/d', { resolve: true });
    expect(outcome).toMatchObject({ status: 'conflict', kept: true });
    expect(existsSync(path.join(repo, '.git', 'MERGE_HEAD'))).toBe(true);
    git(repo, 'merge', '--abort');
  });

  it('refuses on a dirty tree and merges nothing', async () => {
    const work = branchWith('helper/dirty', 'other.txt', 'c\n');
    await work.commit();
    await writeFile(path.join(repo, 'shared.txt'), 'not committed\n');
    const outcome = mergeBranch(repo, 'helper/dirty');
    expect(outcome.status).toBe('refused');
    expect(await readFile(path.join(repo, 'other.txt'), 'utf8')).toBe('a\n');
  });

  it('refuses a branch that does not exist', () => {
    expect(mergeBranch(repo, 'no-such-branch')).toMatchObject({ status: 'refused' });
  });
});

describe('copy clean-up', () => {
  it('sweeps a copy whose branch is merged, keeps one with unsaved work, and lists the kept one with why', async () => {
    const merged = addWorktree(repo, 'run-merged');
    git(merged.path, 'checkout', '-q', '-b', 'codoptic/run-merged');
    await writeFile(path.join(merged.path, 'other.txt'), 'merged work\n');
    git(merged.path, 'commit', '-q', '-am', 'merged work');
    git(repo, 'merge', '-q', '--no-ff', 'codoptic/run-merged', '-m', 'bring in');

    const dirty = addWorktree(repo, 'run-dirty');
    git(dirty.path, 'checkout', '-q', '-b', 'codoptic/run-dirty');
    await writeFile(path.join(dirty.path, 'scratch.txt'), 'unsaved\n');

    expect(copyFolders(repo).map((folder) => folder.branch).sort()).toEqual(['codoptic/run-dirty', 'codoptic/run-merged']);
    const mergedReal = realpathSync(merged.path);
    const dirtyReal = realpathSync(dirty.path);
    const result = sweepCopies(repo);
    expect(result.removed).toEqual([mergedReal]);
    expect(result.kept.map((item) => item.path)).toEqual([dirtyReal]);
    expect(result.kept[0]!.why).toMatch(/unsaved/);
    expect(keptCopies(repo)).toHaveLength(1);
    expect(branchExists('codoptic/run-merged')).toBe(false);
  });

  it('keeps a copy whose commits are not in the project yet', async () => {
    const work = addWorktree(repo, 'run-unmerged');
    git(work.path, 'checkout', '-q', '-b', 'codoptic/run-unmerged');
    await writeFile(path.join(work.path, 'other.txt'), 'not merged\n');
    git(work.path, 'commit', '-q', '-am', 'not merged');
    const result = sweepCopies(repo);
    expect(result.removed).toEqual([]);
    expect(result.kept[0]!.why).toMatch(/not in the project yet/);
  });

  it('removes a copy that changed nothing', () => {
    const idle = addWorktree(repo, 'run-idle');
    git(idle.path, 'checkout', '-q', '-b', 'codoptic/run-idle');
    const idleReal = realpathSync(idle.path);
    expect(sweepCopies(repo).removed).toEqual([idleReal]);
  });

  it('never sweeps a copy that a run is still using', () => {
    const busy = addWorktree(repo, 'run-busy');
    git(busy.path, 'checkout', '-q', '-b', 'codoptic/run-busy');
    expect(sweepCopies(repo, new Set([realpathSync(busy.path)])).removed).toEqual([]);
  });
});
