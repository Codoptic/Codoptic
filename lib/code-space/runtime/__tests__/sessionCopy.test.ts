import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyBranchFor, copyIdFor, finishSessionCopy, sessionCopyStatus, startSessionCopy } from '../sessionCopy';
import { worktreePath } from '../worktreeManager';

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
  dir = mkdtempSync(path.join(os.tmpdir(), 'session-copy-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  project = path.join(dir, 'project');
  mkdirSync(project);
});

afterEach(() => {
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** A repository with one commit, an ignored dependency folder and a .env file the project does not list. */
function repo(): void {
  git(project, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(project, '.gitignore'), 'node_modules/\n.env*\ndist/\ncache-data/\n');
  writeFileSync(path.join(project, 'app.txt'), 'base\n');
  writeFileSync(path.join(project, '.env'), 'SECRET=not-for-a-copy\n');
  writeFileSync(path.join(project, '.env.local'), 'LOCAL=listed\n');
  mkdirSync(path.join(project, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(path.join(project, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
  git(project, ['add', '.gitignore', 'app.txt']);
  git(project, ['commit', '-q', '-m', 'base']);
}

describe('a run with its own copy of the project', () => {
  it('refuses a folder that is not a git repository, and says so', () => {
    writeFileSync(path.join(project, 'a.txt'), 'x');
    const started = startSessionCopy(project, 'run-plain');
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.reason).toMatch(/not a git repository/);
  });

  it('refuses a repository with no commit yet', () => {
    git(project, ['init', '-q', '-b', 'main']);
    const started = startSessionCopy(project, 'run-empty');
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.reason).toMatch(/no commit yet/);
  });

  it('two runs write the same file in two copies: each branch keeps its own version, and the project is untouched', () => {
    repo();
    const a = startSessionCopy(project, 'run-A');
    const b = startSessionCopy(project, 'run-B');
    if (!a.ok || !b.ok) throw new Error('both copies should start');
    expect(a.copy.path).not.toBe(b.copy.path);
    writeFileSync(path.join(a.copy.path, 'app.txt'), 'from run A\n');
    writeFileSync(path.join(b.copy.path, 'app.txt'), 'from run B\n');

    const endA = finishSessionCopy(project, a.copy);
    const endB = finishSessionCopy(project, b.copy);
    expect(endA).toMatchObject({ branch: copyBranchFor('run-A'), removed: true, files: ['app.txt'] });
    expect(endB).toMatchObject({ branch: copyBranchFor('run-B'), removed: true, files: ['app.txt'] });
    expect(git(project, ['show', `${copyBranchFor('run-A')}:app.txt`])).toBe('from run A\n');
    expect(git(project, ['show', `${copyBranchFor('run-B')}:app.txt`])).toBe('from run B\n');
    expect(readFileSync(path.join(project, 'app.txt'), 'utf8')).toBe('base\n');
    expect(existsSync(a.copy.path)).toBe(false);
    expect(existsSync(b.copy.path)).toBe(false);
  });

  it('links the dependency folder the project lists, copies only listed env files, and names the one left behind', () => {
    repo();
    writeFileSync(path.join(project, '.worktreeinclude'), 'node_modules\n.env.local\n');
    const started = startSessionCopy(project, 'run-C');
    if (!started.ok) throw new Error('copy should start');
    const { copy } = started;
    expect(lstatSync(path.join(copy.path, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(copy.path, 'node_modules', 'pkg', 'index.js'), 'utf8')).toContain('module.exports');
    expect(readFileSync(path.join(copy.path, '.env.local'), 'utf8')).toContain('LOCAL=listed');
    expect(existsSync(path.join(copy.path, '.env'))).toBe(false);
    expect(started.notBrought.join('\n')).toMatch(/\.env \(not listed/);
    // The linked folder is never saved on the branch.
    writeFileSync(path.join(copy.path, 'app.txt'), 'changed\n');
    const end = finishSessionCopy(project, copy);
    expect(end.files).toEqual(['app.txt']);
    expect(git(project, ['ls-tree', '--name-only', end.branch])).not.toMatch(/node_modules/);
    expect(existsSync(path.join(project, 'node_modules', 'pkg', 'index.js'))).toBe(true);
  });

  it('keeps the project file a link would point at: the link is removed, the folder it points to is not', () => {
    repo();
    writeFileSync(path.join(project, '.worktreeinclude'), 'node_modules\n');
    const started = startSessionCopy(project, 'run-D');
    if (!started.ok) throw new Error('copy should start');
    finishSessionCopy(project, started.copy);
    expect(existsSync(path.join(project, 'node_modules', 'pkg', 'index.js'))).toBe(true);
  });

  it('names the branch and the saved commit after the request, and keeps the branch when the next request is different', () => {
    repo();
    const first = startSessionCopy(project, 'run-named', 'Thêm hàm titleCase(text), with a very long explanation of everything it should do');
    if (!first.ok) throw new Error('copy should start');
    expect(first.copy.branch).toMatch(/^codoptic\/them-ham-titlecase-text-with-a-very-long-[0-9a-f]{6}$/);
    writeFileSync(path.join(first.copy.path, 'named.txt'), 'x\n');
    finishSessionCopy(project, first.copy, 'Add titleCase');
    expect(git(project, ['log', '-1', '--format=%s', first.copy.branch]).trim()).toBe('Add titleCase');
    const second = startSessionCopy(project, 'run-named', 'Now something else');
    if (!second.ok) throw new Error('copy should start again');
    expect(second.copy.branch).toBe(first.copy.branch);
    finishSessionCopy(project, second.copy);
    expect(copyBranchFor('run-x', '???')).toMatch(/^codoptic\/session-run-x-/);
  });

  it('never brings a tracked folder, or a path outside the project, however the config lists it', () => {
    repo();
    writeFileSync(path.join(project, 'tracked.txt'), 'tracked\n');
    git(project, ['add', 'tracked.txt']);
    git(project, ['commit', '-q', '-m', 'tracked']);
    mkdirSync(path.join(project, 'src'));
    writeFileSync(path.join(project, 'src', 'a.ts'), 'a\n');
    mkdirSync(path.join(project, '.codoptic'));
    writeFileSync(path.join(project, '.codoptic', 'worktree.json'), JSON.stringify({ link: ['src', '../outside', '/etc'], copy: ['../secret.txt'] }));
    const started = startSessionCopy(project, 'run-E');
    if (!started.ok) throw new Error('copy should start');
    expect(existsSync(path.join(started.copy.path, 'src'))).toBe(false);
    // Installed packages come by themselves; nothing the config listed does.
    expect(started.copy.links).toEqual(['node_modules']);
    expect(started.copy.copied).toEqual([]);
    expect(started.notBrought.join('\n')).toMatch(/src \(not an ignored folder/);
    finishSessionCopy(project, started.copy);
  });

  it('keeps the copy, and says why, when it holds ignored files the run made', () => {
    repo();
    const started = startSessionCopy(project, 'run-F');
    if (!started.ok) throw new Error('copy should start');
    mkdirSync(path.join(started.copy.path, 'cache-data'));
    writeFileSync(path.join(started.copy.path, 'cache-data', 'out.bin'), 'kept\n');
    const end = finishSessionCopy(project, started.copy);
    expect(end.removed).toBe(false);
    expect(end.problem).toMatch(/cache-data/);
    expect(existsSync(started.copy.path)).toBe(true);
  });

  it('records the commit a copy started from, and the status says so, with the uncommitted changes left out', () => {
    repo();
    const head = git(project, ['rev-parse', 'HEAD']).trim();
    writeFileSync(path.join(project, 'app.txt'), 'edited, not committed\n');
    const started = startSessionCopy(project, 'run-base', 'Work');
    if (!started.ok) throw new Error('copy should start');
    expect(started.copy.base).toBe(head);
    expect(started.from).toBe('main');
    expect(sessionCopyStatus(project, 'run-base')).toMatchObject({ startedFrom: head.slice(0, 7), notInCopy: ['app.txt'] });
  });

  it('a run that changed nothing leaves its branch at the start and removes its copy', () => {
    repo();
    const started = startSessionCopy(project, 'run-G');
    if (!started.ok) throw new Error('copy should start');
    const end = finishSessionCopy(project, started.copy);
    expect(end).toMatchObject({ branch: copyBranchFor('run-G'), files: [], removed: true });
    expect(git(project, ['rev-parse', copyBranchFor('run-G')])).toBe(git(project, ['rev-parse', 'main']));
    expect(existsSync(worktreePath(project, copyIdFor('run-G')))).toBe(false);
  });
});
