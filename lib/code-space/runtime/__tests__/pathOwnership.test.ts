import { describe, expect, it } from 'vitest';
import { isOwnedPath, normalizeRepoPath } from '../pathOwnership';
import { SubagentGovernor } from '../subagentGovernor';
import { worktreePath } from '../worktreeManager';

// Audit M-05 (T-S9, T-S10) and M-06 (T-W1..T-W3): ownership is decided on a normalised path, and a worktree id is strict.

describe('normalizeRepoPath', () => {
  it('drops ./ and empty segments and refuses escapes', () => {
    expect(normalizeRepoPath('./src//a.ts')).toBe('src/a.ts');
    expect(normalizeRepoPath('src\\a.ts')).toBe('src/a.ts');
    expect(normalizeRepoPath('../outside.ts')).toBeNull();
    expect(normalizeRepoPath('src/../../x')).toBeNull();
    expect(normalizeRepoPath('/etc/passwd')).toBeNull();
    expect(normalizeRepoPath('C:/x')).toBeNull();
    expect(normalizeRepoPath('')).toBeNull();
  });
});

describe('isOwnedPath (audit M-05)', () => {
  it('a forbidden folder is forbidden however it is written (T-S9)', () => {
    const ownership = { allowedPaths: ['**'], forbiddenPaths: ['.git/**'] };
    expect(isOwnedPath('./.git/config', ownership)).toBe(false);
    expect(isOwnedPath('.git/config', ownership)).toBe(false);
    expect(isOwnedPath('.git', ownership)).toBe(false);
  });

  it('an allowed file does not allow a sibling that shares its prefix (T-S10)', () => {
    const ownership = { allowedPaths: ['src/a.ts'], forbiddenPaths: [] };
    expect(isOwnedPath('src/a.ts', ownership)).toBe(true);
    expect(isOwnedPath('src/a.ts.bak', ownership)).toBe(false);
  });

  it('a folder pattern covers its contents, not a folder that merely starts the same way', () => {
    const ownership = { allowedPaths: ['src/dir/**'], forbiddenPaths: [] };
    expect(isOwnedPath('src/dir/x.ts', ownership)).toBe(true);
    expect(isOwnedPath('src/dir2/x.ts', ownership)).toBe(false);
  });

  it('an empty allow-list allows nothing', () => {
    expect(isOwnedPath('src/a.ts', { allowedPaths: [], forbiddenPaths: [] })).toBe(false);
  });

  it('a path that escapes the repo is never owned', () => {
    expect(isOwnedPath('../secret.ts', { allowedPaths: ['**'], forbiddenPaths: [] })).toBe(false);
  });
});

describe('the governor infers ownership without defaulting to everything (audit M-05)', () => {
  it('a task that names no file owns nothing, not the whole repo', () => {
    const governor = new SubagentGovernor();
    const pkg = governor.governPackage(
      { id: 'pkg:1', runId: 'r', title: 'Tidy things', role: 'implementer', task: 'Tidy things up', readOnly: false, dependencies: [], maxToolCalls: 5 } as never,
      { runId: 'r', packages: [] } as never,
    );
    expect(pkg.ownership.allowedPaths).toEqual([]);
  });
});

describe('worktree ids are strict (audit M-06, T-W1..T-W3)', () => {
  it('refuses ids that could step out of the worktree folder', () => {
    expect(() => worktreePath('/repo', '..')).toThrow(/worktree id/i);
    expect(() => worktreePath('/repo', '.')).toThrow(/worktree id/i);
    expect(() => worktreePath('/repo', 'a/../b')).toThrow(/worktree id/i);
    expect(() => worktreePath('/repo', '../../etc')).toThrow(/worktree id/i);
    expect(() => worktreePath('/repo', '')).toThrow(/worktree id/i);
  });

  it('accepts a plain package id and keeps it in the worktree folder', () => {
    const dest = worktreePath('/repo', 'pkg-1_impl');
    expect(dest.endsWith('pkg-1_impl')).toBe(true);
    expect(dest).toContain('worktrees');
  });
});
