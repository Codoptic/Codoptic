import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pushPictureFiles, PROOF_BRANCH } from '../pictures';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, args: string[]) => {
  const out = spawnSync('git', args, { cwd, encoding: 'utf8', env: ENV });
  if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`);
  return out.stdout.trim();
};

let work: string;
let remote: string;
let project: string;
beforeEach(async () => {
  work = await mkdtemp(path.join(os.tmpdir(), 'deliv-pics-'));
  remote = path.join(work, 'origin.git');
  project = path.join(work, 'project');
  git(work, ['init', '-q', '--bare', '-b', 'trunk', remote]);
  git(work, ['clone', '-q', remote, project]);
  await writeFile(path.join(project, 'app.txt'), 'x\n');
  git(project, ['add', 'app.txt']);
  git(project, ['commit', '-q', '-m', 'first']);
  git(project, ['push', '-q', 'origin', 'HEAD:refs/heads/trunk']);
  git(project, ['checkout', '-q', '-b', 'codoptic/change']);
  await writeFile(path.join(project, 'app.txt'), 'changed\n');
  git(project, ['commit', '-qam', 'change']);
  git(project, ['push', '-q', 'origin', 'codoptic/change']);
});
afterEach(async () => rm(work, { recursive: true, force: true }));

describe('fault 9: pictures go to codoptic-proof, never the change branch', () => {
  it('pushes the pictures to a folder for the pull request on the proof branch, and the change branch is untouched', async () => {
    const shot = path.join(work, 'home page.png');
    await writeFile(shot, Buffer.from([137, 80, 78, 71]));
    const changeBefore = git(remote, ['rev-parse', 'refs/heads/codoptic/change']);
    const result = await pushPictureFiles({ copyPath: project, prNumber: 7, owner: 'acme', repo: 'app', screenshots: [shot] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.urls).toEqual([`https://github.com/acme/app/blob/${PROOF_BRANCH}/pr-7/home-page.png?raw=true`]);
    expect(git(remote, ['ls-tree', '-r', '--name-only', `refs/heads/${PROOF_BRANCH}`])).toBe('pr-7/home-page.png');
    expect(git(remote, ['rev-parse', 'refs/heads/codoptic/change'])).toBe(changeBefore);
    // The person's checkout still sits on its own branch with its own file.
    expect(git(project, ['branch', '--show-current'])).toBe('codoptic/change');
  });

  it('a second pull request adds its folder and keeps the first one', async () => {
    const one = path.join(work, 'a.png');
    const two = path.join(work, 'b.png');
    await writeFile(one, Buffer.from([1]));
    await writeFile(two, Buffer.from([2]));
    expect((await pushPictureFiles({ copyPath: project, prNumber: 7, owner: 'acme', repo: 'app', screenshots: [one] })).ok).toBe(true);
    expect((await pushPictureFiles({ copyPath: project, prNumber: 8, owner: 'acme', repo: 'app', screenshots: [two] })).ok).toBe(true);
    expect(git(remote, ['ls-tree', '-r', '--name-only', `refs/heads/${PROOF_BRANCH}`]).split('\n').sort()).toEqual(['pr-7/a.png', 'pr-8/b.png']);
  });

  it('a push that is refused says so, and nothing is reported as pushed', async () => {
    const shot = path.join(work, 'c.png');
    await writeFile(shot, Buffer.from([3]));
    git(remote, ['update-ref', '-d', 'refs/heads/trunk']);
    const hook = path.join(remote, 'hooks', 'pre-receive');
    await writeFile(hook, '#!/bin/sh\necho "refused by test" >&2\nexit 1\n', { mode: 0o755 });
    const result = await pushPictureFiles({ copyPath: project, prNumber: 9, owner: 'acme', repo: 'app', screenshots: [shot] });
    expect(result.ok).toBe(false);
  });

  it('a picture over 5 MB is refused before anything is pushed', async () => {
    const big = path.join(work, 'big.png');
    await writeFile(big, Buffer.alloc(5 * 1024 * 1024 + 1));
    const result = await pushPictureFiles({ copyPath: project, prNumber: 10, owner: 'acme', repo: 'app', screenshots: [big] });
    expect(result).toEqual({ ok: false, why: 'a picture is larger than 5 MB: big.png' });
  });
});
