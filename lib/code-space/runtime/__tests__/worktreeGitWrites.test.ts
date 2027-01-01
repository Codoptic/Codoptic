// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildBwrapArgs } from '../sandboxLinux';
import { linkedGit } from '../sandboxPaths';
import { buildSeatbeltProfile } from '../sandboxRuntime';

const WHO = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
let base: string;
let repo: string;
let copy: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...WHO } }).trim();

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'wtgit-')));
  repo = path.join(base, 'demo');
  copy = path.join(base, 'copies', 'one');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'a.txt'), '1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'one');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', copy);
});

function inSandbox(script: string, extra: { readOnlyProject?: boolean } = {}) {
  // No temporary folder is offered: only the rules under test can open a place.
  const profile = buildSeatbeltProfile({ root: copy, network: true, home: path.join(base, 'home'), tmp: [], protectProject: true, ...extra });
  return spawnSync('/usr/bin/sandbox-exec', ['-p', profile, '/bin/sh', '-c', script], { cwd: copy, encoding: 'utf8', env: { ...process.env, ...WHO } });
}

describe.runIf(process.platform === 'darwin')('git in a worktree, from a sandboxed command', () => {
  it('add, commit, a new branch and deleting it work, and the main folder is not touched', () => {
    const run = inSandbox('echo 2 > a.txt && git add a.txt && git commit -q -m two && git branch extra && git pack-refs --all && git branch -D extra && git stash list');
    expect(run.stderr).not.toMatch(/fatal|not permitted/i);
    expect(run.status).toBe(0);
    expect(git(copy, 'log', '--format=%s')).toBe('two\none');
    expect(git(repo, 'log', '--format=%s')).toBe('one');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('hooks and config stay closed, in the main repository and for the worktree, and so does the .git file', () => {
    const own = path.join(repo, '.git', 'worktrees', 'one');
    for (const file of [path.join(repo, '.git', 'hooks', 'pre-commit'), path.join(own, 'config.worktree'), path.join(own, 'hooks', 'x'), path.join(repo, 'b.txt'), path.join(repo, '.git', 'worktrees', 'two')]) {
      inSandbox(`echo bad > '${file}'`);
      expect(existsSync(file), file).toBe(false);
    }
    for (const file of [path.join(copy, '.git'), path.join(repo, '.git', 'config'), path.join(own, 'commondir'), path.join(own, 'gitdir'), path.join(repo, '.git', 'HEAD'), path.join(repo, 'a.txt')]) {
      const before = readFileSync(file, 'utf8');
      inSandbox(`echo bad > '${file}'; mv '${file}' '${copy}/moved'; rm -f '${file}'`);
      expect(readFileSync(file, 'utf8'), file).toBe(before);
    }
  });

  it('a read-only run writes neither the copy nor the repository', () => {
    expect(inSandbox('echo 2 > a.txt', { readOnlyProject: true }).status).not.toBe(0);
    expect(inSandbox('git branch extra', { readOnlyProject: true }).status).not.toBe(0);
    expect(git(repo, 'branch', '--list', 'extra')).toBe('');
  });
});

describe('which repository a worktree opens', () => {
  it('only one that names the worktree back: a .git file that points at another repository opens nothing', () => {
    expect(linkedGit(copy)?.writable).toContain(path.join(repo, '.git', 'worktrees', 'one'));
    const other = path.join(base, 'copies', 'forged');
    mkdirSync(other);
    writeFileSync(path.join(other, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'one')}\n`);
    expect(linkedGit(other)).toBeNull();
    writeFileSync(path.join(other, '.git'), `gitdir: ${path.join(repo, '.git')}\n`);
    expect(linkedGit(other)).toBeNull();
    writeFileSync(path.join(other, '.git'), 'nothing');
    expect(linkedGit(other)).toBeNull();
  });

  it('on Linux a missing worktree config is covered when the repository reads one, and left alone when it does not', () => {
    const file = path.join(repo, '.git', 'worktrees', 'one', 'config.worktree');
    const covers = () => buildBwrapArgs({ root: copy, network: true, home: path.join(base, 'home'), tmp: [], protectProject: true }, '/bin/true', []).some((arg, index, all) => arg === '/dev/null' && all[index + 1] === file);
    expect(covers()).toBe(false);
    git(repo, 'config', 'extensions.worktreeConfig', 'true');
    expect(covers()).toBe(true);
  });

  it('an ordinary repository and a plain folder have none', () => {
    expect(linkedGit(repo)).toBeNull();
    expect(linkedGit(base)).toBeNull();
    expect(linkedGit(path.join(base, 'not-there'))).toBeNull();
  });
});
