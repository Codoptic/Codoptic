// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { listBranches, switchBranch } from '../gitBranches';
import { acquireWorkspaceLock, releaseWorkspaceLock } from '../workspaceLock';

let root = '';
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-C', root, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
const write = (text: string) => writeFileSync(path.join(root, 'a.txt'), text);
const names = async () => (await listBranches(root))!.map((branch) => `${branch.current ? '*' : ''}${branch.name}${branch.remote ? `@${branch.remote}` : ''}`);

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'branches-')));
  git('init', '-q', '-b', 'main');
  write('one\n');
  git('add', '-A');
  git('commit', '-qm', 'one');
  git('switch', '-qc', 'feature/two');
  write('two\n');
  git('commit', '-qam', 'two');
  git('switch', '-q', 'main');
  git('update-ref', 'refs/remotes/origin/shared', 'feature/two');
  git('config', 'remote.origin.url', root);
  git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('lists the branch in use first, and those only on the remote', async () => {
  expect(await names()).toEqual(['*main', 'feature/two', 'shared@origin']);
  const plain = mkdtempSync(path.join(os.tmpdir(), 'plain-'));
  expect(await listBranches(plain)).toBeNull();
  rmSync(plain, { recursive: true });
});

it('switches, makes a new branch, and follows one from the remote', async () => {
  await switchBranch(root, 'feature/two', false);
  expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('two\n');
  await switchBranch(root, 'mine', true);
  await switchBranch(root, 'shared', false);
  expect(git('branch', '--show-current')).toBe('shared');
  expect(git('config', 'branch.shared.remote')).toBe('origin');
});

it('never loses unsaved work: git keeps it, or the switch is refused with the file named', async () => {
  write('unsaved\n');
  await expect(switchBranch(root, 'feature/two', false)).rejects.toThrow(/Unsaved work would be lost in a\.txt/);
  expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('unsaved\n');
  await switchBranch(root, 'keeps-it', true);
  expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('unsaved\n');
});

it('refuses bad and unknown names, and a project a run is working in', async () => {
  for (const bad of ['--orphan', 'two words', 'a..b']) await expect(switchBranch(root, bad, true)).rejects.toThrow(/not a valid branch name/);
  await expect(switchBranch(root, '-', false)).rejects.toThrow(/no longer exists/);
  await expect(switchBranch(root, 'main', true)).rejects.toThrow(/already exists/);
  acquireWorkspaceLock(root, 'run:1');
  await expect(switchBranch(root, 'feature/two', false)).rejects.toThrow(/Another run is changing this project/);
  releaseWorkspaceLock(root, 'run:1');
});

it('does not run the repository’s own hooks', async () => {
  const mark = path.join(root, 'ran');
  writeFileSync(path.join(root, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
  await switchBranch(root, 'feature/two', false);
  expect(existsSync(mark)).toBe(false);
});
