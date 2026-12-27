import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { abortMerge, continueMerge, mergeStatus } from '../branchMerge';

// Real git in temp folders: a conflicted merge is reported with its base, a merge is finished only when the index is clean,
// the markers are gone and the checks pass, and an abort restores the branch. The person's own changes are never committed or reset.
let repo: string;
let stateDir: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const pass = () => ({ ok: true, output: '' });
const mergeOpen = () => existsSync(path.join(repo, '.git', 'MERGE_HEAD'));

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'merge-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  repo = await mkdtemp(path.join(os.tmpdir(), 'merge-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(path.join(repo, 'shared.txt'), 'one\ntwo\nthree\n');
  await writeFile(path.join(repo, 'other.txt'), 'a\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  // Both sides change the same line of shared.txt, so git stops the merge with a conflict.
  git(repo, 'checkout', '-q', '-b', 'feature/x', 'main');
  await writeFile(path.join(repo, 'shared.txt'), 'one\nTHEIRS\nthree\n');
  git(repo, 'commit', '-q', '-am', 'theirs');
  git(repo, 'checkout', '-q', 'main');
  await writeFile(path.join(repo, 'shared.txt'), 'one\nMINE\nthree\n');
  git(repo, 'commit', '-q', '-am', 'mine');
  try {
    git(repo, 'merge', '--no-ff', '--no-edit', 'feature/x');
  } catch {
    // The conflict is the point of the fixture.
  }
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
  delete process.env.CODOPTIC_STATE_DIR;
});

describe('mergeStatus', () => {
  it('reports the conflicted file with both sides and the common ancestor of the hunk', async () => {
    const status = mergeStatus(repo);
    expect(status.open).toBe(true);
    expect(status.files.map((file) => file.path)).toEqual(['shared.txt']);
    const block = status.files[0]!.blocks[0]!;
    expect(block.current).toContain('MINE');
    expect(block.base).toContain('two');
    expect(block.incoming).toContain('THEIRS');
  });

  it('says nothing is open when no merge is under way', async () => {
    git(repo, 'merge', '--abort');
    expect(mergeStatus(repo)).toEqual({ open: false, files: [] });
  });
});

describe('continueMerge', () => {
  it('refuses while git still lists the file as unmerged, and commits nothing', async () => {
    const outcome = await continueMerge(repo, pass);
    expect(outcome).toMatchObject({ ok: false });
    expect(outcome.ok === false && outcome.reason).toContain('shared.txt');
    expect(mergeOpen()).toBe(true);
  });

  it('refuses when a conflict marker is typed back after the file was staged', async () => {
    await writeFile(path.join(repo, 'shared.txt'), 'one\nRESOLVED\nthree\n');
    git(repo, 'add', '--', 'shared.txt');
    await writeFile(path.join(repo, 'shared.txt'), 'one\n<<<<<<< current\nRESOLVED\n>>>>>>> incoming\nthree\n');
    const outcome = await continueMerge(repo, pass);
    expect(outcome.ok === false && outcome.reason).toContain('conflict markers');
    expect(mergeOpen()).toBe(true);
  });

  it('refuses when the project checks fail, and the merge stays open to fix', async () => {
    await writeFile(path.join(repo, 'shared.txt'), 'one\nRESOLVED\nthree\n');
    git(repo, 'add', '--', 'shared.txt');
    const outcome = await continueMerge(repo, () => ({ ok: false, output: 'tests failed' }));
    expect(outcome).toMatchObject({ ok: false });
    expect(outcome.ok === false && outcome.reason).toContain('tests failed');
    expect(mergeOpen()).toBe(true);
  });

  it('refuses while the person has an uncommitted change outside the merge, and leaves it alone', async () => {
    await writeFile(path.join(repo, 'shared.txt'), 'one\nRESOLVED\nthree\n');
    git(repo, 'add', '--', 'shared.txt');
    await writeFile(path.join(repo, 'other.txt'), 'mine, not committed\n');
    const outcome = await continueMerge(repo, pass);
    expect(outcome.ok === false && outcome.reason).toContain('other.txt');
    expect(await readFile(path.join(repo, 'other.txt'), 'utf8')).toBe('mine, not committed\n');
    expect(mergeOpen()).toBe(true);
  });

  it('commits the settled merge with two parents, and leaves no merge open', async () => {
    await writeFile(path.join(repo, 'shared.txt'), 'one\nRESOLVED\nthree\n');
    const outcome = await continueMerge(repo, pass);
    expect(outcome).toMatchObject({ ok: true });
    expect(mergeOpen()).toBe(false);
    expect(git(repo, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length).toBe(3);
    expect(git(repo, 'show', 'HEAD:shared.txt')).toBe('one\nRESOLVED\nthree');
  });
});

describe('continueMerge with what the run changed itself', () => {
  it('commits a fix outside the merge that the run made, also when a file of the merge is gone', async () => {
    await writeFile(path.join(repo, 'shared.txt'), 'one\nRESOLVED\nthree\n');
    await writeFile(path.join(repo, 'other.txt'), 'fixed to fit\n');
    await writeFile(path.join(repo, 'n\u00e9w file.txt'), 'new\n');
    const outcome = await continueMerge(repo, pass, ['other.txt', 'n\u00e9w file.txt', 'gone-long-ago.txt']);
    expect(outcome).toMatchObject({ ok: true });
    expect(git(repo, 'show', 'HEAD:other.txt')).toBe('fixed to fit');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });
});

describe('abortMerge', () => {
  it('ends the merge and puts the branch back exactly where it was before', async () => {
    const before = git(repo, 'rev-parse', 'HEAD');
    expect(abortMerge(repo)).toEqual({ ok: true });
    expect(mergeOpen()).toBe(false);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(repo, 'show', 'HEAD:shared.txt')).toBe('one\nMINE\nthree');
    expect(git(repo, 'status', '--porcelain', '--untracked-files=no')).toBe('');
  });

  it('refuses while the person has an uncommitted change outside the merge, and keeps the merge open', async () => {
    await writeFile(path.join(repo, 'other.txt'), 'mine, not committed\n');
    const outcome = abortMerge(repo);
    expect(outcome.ok).toBe(false);
    expect(mergeOpen()).toBe(true);
    expect(await readFile(path.join(repo, 'other.txt'), 'utf8')).toBe('mine, not committed\n');
  });
});

describe('hooks while a merge is finished', () => {
  it('runs none: the agent could have written one, and this commit is made outside its sandbox', async () => {
    const ran = path.join(stateDir, 'hook-ran');
    for (const name of ['pre-commit', 'commit-msg', 'post-commit', 'post-merge']) await writeFile(path.join(repo, '.git', 'hooks', name), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
    await writeFile(path.join(repo, 'shared.txt'), 'one\nBOTH\nthree\n');
    expect(await continueMerge(repo, pass)).toMatchObject({ ok: true });
    expect(mergeOpen()).toBe(false);
    expect(existsSync(ran)).toBe(false);
  });
});
