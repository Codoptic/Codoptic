import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countLines, projectDetails, readPullRequest } from '../projectDetails';

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'codoptic-details-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', root, ...args], { stdio: 'pipe' });

describe('projectDetails', () => {
  it('names the instruction files and notes of a folder without git', async () => {
    writeFileSync(path.join(root, 'AGENTS.md'), 'x');
    mkdirSync(path.join(root, 'memories'));
    writeFileSync(path.join(root, 'memories', 'decisions.md'), 'x');
    expect(await projectDetails(root)).toEqual({ git: null, instructions: ['AGENTS.md'], notes: ['memories/decisions.md'] });
  });

  it('counts what is not committed, new files included, and says when nothing is followed', async () => {
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\n');
    expect((await projectDetails(root)).git).toMatchObject({ branch: 'main', files: 1, added: 0 });
    git('add', '.');
    git('commit', '-qm', 'first');
    writeFileSync(path.join(root, 'a.txt'), 'one\nthree\nfour\n');
    writeFileSync(path.join(root, 'b.txt'), 'new\n');
    expect((await projectDetails(root)).git).toEqual({ branch: 'main', added: 2, removed: 1, files: 2, ahead: null, onGitHub: false });
  });
});

describe('reading git and gh', () => {
  it('skips binary files when it counts lines', () => expect(countLines('3\t1\ta.ts\n-\t-\tb.png')).toEqual({ added: 3, removed: 1 }));
  const pull = (change: object) => JSON.stringify({ number: 7, url: 'https://github.com/a/b/pull/7', title: 'T', state: 'OPEN', isDraft: false, statusCheckRollup: [], ...change });
  it('gives one word for the state and one for the checks', () => {
    expect(readPullRequest(pull({}))).toMatchObject({ state: 'open', checks: 'none' });
    expect(readPullRequest(pull({ isDraft: true, statusCheckRollup: [{ conclusion: 'SUCCESS' }, { status: 'IN_PROGRESS', conclusion: '' }] }))).toMatchObject({ state: 'draft', checks: 'running' });
    expect(readPullRequest(pull({ state: 'MERGED', statusCheckRollup: [{ conclusion: 'FAILURE' }, { conclusion: 'SUCCESS' }] }))).toMatchObject({ state: 'merged', checks: 'failing' });
  });
  it('takes no address that is not a pull request', () => expect(readPullRequest(pull({ url: 'javascript:alert(1)' }))).toBeNull());
});
