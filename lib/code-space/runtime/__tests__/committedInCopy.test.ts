// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addWorktree, handOffWorktree, unsavedCommits } from '../worktreeManager';

/**
 * A helper can commit in its own copy from the terminal. Its folder is then clean, and a hand-over that looked only for uncommitted
 * files removed the folder and made no branch: the commit was left with nothing pointing at it (seen with a real model, 1 January 2027).
 */
describe('work a helper committed itself in its own copy', () => {
  const saved = process.env.CODOPTIC_STATE_DIR;
  let repo: string;
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  const copy = (id = 'helper-a', ref?: string) => {
    const made = addWorktree(repo, id, ref);
    expect(made.ok).toBe(true);
    return made.path;
  };
  const commit = (cwd: string, name: string, text = name) => {
    writeFileSync(path.join(cwd, name), text);
    git(cwd, 'add', name);
    git(cwd, 'commit', '-q', '-m', `add ${name}`);
  };

  beforeEach(() => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'committed-')));
    process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
    repo = path.join(dir, 'repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    commit(repo, 'README.md');
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = saved;
  });

  it('is handed over on the branch, every file of every commit named, and the folder goes', () => {
    const own = copy();
    commit(own, 'one.txt');
    commit(own, 'two.txt');
    const handed = handOffWorktree(repo, 'helper-a', 'codoptic/helper-a', 'Helper');
    expect(handed).toEqual({ branch: 'codoptic/helper-a', files: ['one.txt', 'two.txt'], excluded: [] });
    expect(git(repo, 'show', 'codoptic/helper-a:one.txt')).toBe('one.txt');
    expect(existsSync(own)).toBe(false);
  });

  it('is handed over together with files it left uncommitted', () => {
    const own = copy();
    commit(own, 'one.txt');
    writeFileSync(path.join(own, 'late.txt'), 'late');
    expect(handOffWorktree(repo, 'helper-a', 'codoptic/helper-a', 'Helper').files).toEqual(['late.txt', 'one.txt']);
  });

  it('is handed over when the helper committed on a branch it made itself', () => {
    const own = copy();
    git(own, 'checkout', '-q', '-b', 'mine');
    commit(own, 'one.txt');
    expect(handOffWorktree(repo, 'helper-a', 'codoptic/helper-a', 'Helper')).toMatchObject({ branch: 'codoptic/helper-a', files: ['one.txt'] });
  });

  it('is counted from where the copy started, not from where the project is now', () => {
    commit(repo, 'second.txt');
    const own = copy('helper-a', 'HEAD~1');
    commit(repo, 'third.txt');
    commit(own, 'one.txt');
    expect(handOffWorktree(repo, 'helper-a', 'codoptic/helper-a', 'Helper').files).toEqual(['one.txt']);
  });

  it('a copy that holds nothing new still leaves nothing behind, also when it started from another branch or undid its own commit', () => {
    git(repo, 'checkout', '-q', '-b', 'other');
    commit(repo, 'other.txt');
    git(repo, 'checkout', '-q', 'main');
    copy('helper-a', 'other');
    expect(handOffWorktree(repo, 'helper-a', 'codoptic/helper-a', 'Helper')).toEqual({ branch: null, files: [] });
    const own = copy('helper-b');
    commit(own, 'one.txt');
    git(own, 'revert', '--no-edit', 'HEAD');
    expect(handOffWorktree(repo, 'helper-b', 'codoptic/helper-b', 'Helper')).toEqual({ branch: null, files: [] });
    expect(git(repo, 'branch', '--list', 'codoptic/*')).toBe('');
  });

  it('commits no branch holds are counted before a worktree is removed', () => {
    const own = copy('agent-a');
    expect(unsavedCommits(own)).toBe(0);
    commit(own, 'one.txt');
    expect(unsavedCommits(own)).toBe(1);
    git(own, 'branch', 'kept');
    expect(unsavedCommits(own)).toBe(0);
  });
});
