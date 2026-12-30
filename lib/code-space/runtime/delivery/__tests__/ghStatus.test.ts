import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { githubStatus, resetGithubStatusCache } from '../ghStatus';

// A fake gh on PATH: never reaches GitHub. Each test writes the script it needs.
let dir: string;
let oldPath: string | undefined;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'deliv-gh-'));
  oldPath = process.env.PATH;
  resetGithubStatusCache();
});
afterEach(async () => {
  process.env.PATH = oldPath;
  await rm(dir, { recursive: true, force: true });
});

async function fakeGh(body: string) {
  const bin = path.join(dir, 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'gh'), `#!/bin/sh\n${body}\n`);
  await chmod(path.join(bin, 'gh'), 0o755);
  process.env.PATH = `${bin}:${oldPath}`;
}

describe('gh is checked before anything is switched on', () => {
  it('says gh is not installed, and what to do', async () => {
    process.env.PATH = dir; // no gh here
    const status = await githubStatus();
    expect(status).toMatchObject({ ready: false, title: 'The GitHub CLI (gh) is not installed' });
    expect(status.ready === false && status.how).toContain('brew install gh');
  });

  it('says gh is not signed in, and what to do', async () => {
    await fakeGh('echo "You are not logged into any GitHub hosts. To log in, run: gh auth login" >&2\nexit 1');
    const status = await githubStatus();
    expect(status).toMatchObject({ ready: false, title: 'The GitHub CLI (gh) is not signed in' });
    expect(status.ready === false && status.how).toContain('gh auth login');
  });

  it('is ready when gh reports a signed-in account', async () => {
    await fakeGh('echo "Logged in to github.com"\nexit 0');
    expect(await githubStatus()).toEqual({ ready: true });
  });
});
