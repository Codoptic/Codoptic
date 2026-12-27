import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyBranchFor, finishSessionCopy, mergeSessionCopy, sessionCopyStatus, startSessionCopy } from '../sessionCopy';

// A copy can start from another branch (stacked on it). Its diff is only its own changes, and it merges after the branch under it.
const NAMES = ['CODOPTIC_STATE_DIR'] as const;
const saved = NAMES.map((name) => process.env[name]);
let dir: string;
let project: string;

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

beforeEach(() => {
  dir = mkdtempSync(path.join(process.cwd(), '.tmp-stacked-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  project = path.join(dir, 'project');
  mkdirSync(project);
  git(project, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(project, '.gitignore'), 'node_modules/\n');
  writeFileSync(path.join(project, 'app.txt'), 'base\n');
  git(project, ['add', '.gitignore', 'app.txt']);
  git(project, ['commit', '-q', '-m', 'base']);
});

afterEach(() => {
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** Run A adds a.txt in its own copy and saves it on its branch. Returns that branch. */
function firstRunSavesFile(): string {
  const first = startSessionCopy(project, 'run-A', 'First');
  if (!first.ok) throw new Error(first.reason);
  writeFileSync(path.join(first.copy.path, 'a.txt'), 'from run A\n');
  const ended = finishSessionCopy(project, first.copy, 'First');
  expect(ended.removed).toBe(true);
  return ended.branch;
}

describe('a run copy stacked on another branch', () => {
  it('starts from that branch, so its diff shows only its own changes', () => {
    const under = firstRunSavesFile();
    const stacked = startSessionCopy(project, 'run-B', 'Second', { onto: under });
    if (!stacked.ok) throw new Error(stacked.reason);
    expect(readFileSync(path.join(stacked.copy.path, 'a.txt'), 'utf8')).toBe('from run A\n');
    expect(stacked.copy.base).toBe(git(project, ['rev-parse', under]).trim());
    writeFileSync(path.join(stacked.copy.path, 'b.txt'), 'from run B\n');
    finishSessionCopy(project, stacked.copy, 'Second');

    expect(sessionCopyStatus(project, 'run-B')?.changes.map((change) => change.file)).toEqual(['b.txt']);
  });

  it('will not merge before the branch it stacks on is in the project, and changes nothing', () => {
    const under = firstRunSavesFile();
    const stacked = startSessionCopy(project, 'run-B', 'Second', { onto: under });
    if (!stacked.ok) throw new Error(stacked.reason);
    writeFileSync(path.join(stacked.copy.path, 'b.txt'), 'from run B\n');
    finishSessionCopy(project, stacked.copy, 'Second');

    const merged = mergeSessionCopy(project, 'run-B');

    expect(merged.ok).toBe(false);
    if (!merged.ok) expect(merged.reason).toContain(under);
    expect(existsSync(path.join(project, 'b.txt'))).toBe(false);
  });

  it('merges in order: the branch under it first, then the stacked copy, and both changes reach the project', () => {
    const under = firstRunSavesFile();
    const stacked = startSessionCopy(project, 'run-B', 'Second', { onto: under });
    if (!stacked.ok) throw new Error(stacked.reason);
    writeFileSync(path.join(stacked.copy.path, 'b.txt'), 'from run B\n');
    finishSessionCopy(project, stacked.copy, 'Second');

    expect(mergeSessionCopy(project, 'run-A').ok).toBe(true);
    expect(mergeSessionCopy(project, 'run-B')).toMatchObject({ ok: true, into: 'main' });
    expect(readFileSync(path.join(project, 'a.txt'), 'utf8')).toBe('from run A\n');
    expect(readFileSync(path.join(project, 'b.txt'), 'utf8')).toBe('from run B\n');
    expect(spawnSync('git', ['merge-base', '--is-ancestor', copyBranchFor('run-B', 'Second'), 'main'], { cwd: project }).status).toBe(0);
  });

  it('refuses to start from a branch that does not exist, and changes nothing', () => {
    const started = startSessionCopy(project, 'run-C', 'Third', { onto: 'no-such-branch' });
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.reason).toMatch(/no branch called no-such-branch/);
    expect(existsSync(path.join(project, '.codoptic'))).toBe(false);
  });

  it('a copy keeps the branch it stacked on, and refuses a request to stack it somewhere else', () => {
    const under = firstRunSavesFile();
    expect(startSessionCopy(project, 'run-B', 'Second', { onto: under }).ok).toBe(true);
    const other = startSessionCopy(project, 'run-B', 'Second', { onto: 'main' });
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.reason).toMatch(/already started from/);
    // A later run that says nothing about the base carries on in the same copy.
    expect(startSessionCopy(project, 'run-B', 'Second').ok).toBe(true);
  });
});

describe('the branch a copy starts from is checked', () => {
  it('refuses a name git would not accept as a branch, and changes nothing', () => {
    const started = startSessionCopy(project, 'run-bad', 'Bad', { onto: 'bad name~' });
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.reason).toMatch(/not a valid branch name/);
  });
});
