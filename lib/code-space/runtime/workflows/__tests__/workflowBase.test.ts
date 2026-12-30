import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { combineBranches } from '../workflowBase';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
}

let repo: string;

function branchWith(name: string, files: Record<string, string>): string {
  git(repo, ['checkout', '-q', 'main']);
  git(repo, ['checkout', '-q', '-b', name]);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', name]);
  git(repo, ['checkout', '-q', 'main']);
  return name;
}

beforeEach(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'base-test-'));
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(repo, 'shared.txt'), 'start\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'start']);
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('combining the work of several steps into one start', () => {
  it('starts from both parallel writers, and the temporary branch is removed afterwards', () => {
    const a = branchWith('helper-a', { 'src/a.ts': 'a\n' });
    const b = branchWith('helper-b', { 'src/b.ts': 'b\n' });
    const start = combineBranches(repo, 'wf-test', [
      { step: 'one', branch: a, changedFiles: ['src/a.ts'] },
      { step: 'two', branch: b, changedFiles: ['src/b.ts'] },
    ]);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    expect(git(repo, ['show', `${start.ref}:src/a.ts`])).toBe('a');
    expect(git(repo, ['show', `${start.ref}:src/b.ts`])).toBe('b');
    start.release();
    expect(git(repo, ['branch', '--list', start.ref!])).toBe('');
  });

  it('keeps both writers when a chain runs through a read step', () => {
    const a = branchWith('helper-a', { 'src/a.ts': 'a\n' });
    const b = branchWith('helper-b', { 'src/a.ts': 'a\n', 'src/b.ts': 'b\n' });
    const start = combineBranches(repo, 'wf-chain', [
      { step: 'write-a', branch: a, changedFiles: ['src/a.ts'] },
      { step: 'write-b', branch: b, changedFiles: ['src/b.ts'] },
    ]);
    expect(start.ok).toBe(true);
    if (start.ok) {
      expect(git(repo, ['show', `${start.ref}:src/b.ts`])).toBe('b');
      start.release();
    }
  });

  it('refuses when two steps changed the same lines, names the files and the steps, and leaves the project alone', () => {
    const before = git(repo, ['rev-parse', 'HEAD']);
    const x = branchWith('helper-x', { 'shared.txt': 'x\n' });
    const y = branchWith('helper-y', { 'shared.txt': 'y\n' });
    const start = combineBranches(repo, 'wf-conflict', [
      { step: 'edit-x', branch: x, changedFiles: ['shared.txt'] },
      { step: 'edit-y', branch: y, changedFiles: ['shared.txt'] },
    ]);
    expect(start.ok).toBe(false);
    if (!start.ok) {
      expect(start.reason).toMatch(/edit-x/);
      expect(start.reason).toMatch(/edit-y/);
      expect(start.reason).toMatch(/shared\.txt/);
      expect(start.reason).toMatch(/Nothing in the project changed/);
    }
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(before);
    expect(git(repo, ['status', '--porcelain'])).toBe('');
    expect(git(repo, ['branch', '--list', 'codoptic/base-*'])).toBe('');
  });
});
