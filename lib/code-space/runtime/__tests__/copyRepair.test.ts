import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyInUse, finishSessionCopy, startSessionCopy } from '../sessionCopy';
import { addWorktree, worktreePath } from '../worktreeManager';
import { sweepCopies } from '../worktreeCleanup';

// The folders a live run is working in; the real list reads the run index, which these tests do not start.
const live = vi.hoisted(() => ({ roots: new Set<string>() }));
vi.mock('../worktreeCleanup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../worktreeCleanup')>()),
  activeProjectRoots: async () => live.roots,
}));

// Throwaway repositories for the copy repairs: nothing here touches a real project or the network.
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
  dir = mkdtempSync(path.join(os.tmpdir(), 'copy-repair-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  project = path.join(dir, 'project');
  mkdirSync(project);
  git(project, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(project, '.gitignore'), 'node_modules/\ndata/\n');
  writeFileSync(path.join(project, 'app.txt'), 'base\n');
  git(project, ['add', '.gitignore', 'app.txt']);
  git(project, ['commit', '-q', '-m', 'base']);
});

afterEach(() => {
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('copies never lose what a run made', () => {
  it('keeps a helper copy that holds an ignored file the run made, and removes nothing with it', () => {
    addWorktree(project, 'run-keep');
    const copy = worktreePath(project, 'run-keep');
    git(copy, ['checkout', '-q', '-b', 'codoptic/feature']);
    writeFileSync(path.join(copy, 'app.txt'), 'changed\n');
    git(copy, ['commit', '-q', '-am', 'change']);
    git(project, ['merge', '-q', '--ff-only', 'codoptic/feature']);
    // Ignored by .gitignore, so `git status` without --ignored does not list it.
    mkdirSync(path.join(copy, 'data'));
    writeFileSync(path.join(copy, 'data', 'embeddings.bin'), 'vectors');

    const swept = sweepCopies(project);

    expect(swept.removed).toEqual([]);
    expect(existsSync(path.join(copy, 'data', 'embeddings.bin'))).toBe(true);
    expect(swept.kept.map((item) => item.path)).toContain(realpathSync(copy));
  });

  it('leaves out a credential in a conversation copy, names it, and commits the rest', () => {
    const started = startSessionCopy(project, 'run-secret', 'Add config');
    if (!started.ok) throw new Error(started.reason);
    const copy = started.copy;
    mkdirSync(path.join(copy.path, 'config'));
    writeFileSync(path.join(copy.path, 'config', 'credentials.json'), '{"apiKey": "AKIAIOSFODNN7EXAMPLE", "password": "hunter2hunter2"}\n');
    writeFileSync(path.join(copy.path, 'app.txt'), 'changed\n');

    const ended = finishSessionCopy(project, copy, 'Add config');

    expect(ended.files).toEqual(['app.txt']);
    expect(ended.excluded?.map((item) => item.path)).toEqual(['config/credentials.json']);
    expect(git(project, ['ls-tree', '-r', '--name-only', ended.branch])).not.toContain('config/credentials.json');
  });

  it('runs no commit hook on a save: the run may have written it, and the save happens outside its sandbox', () => {
    const ran = path.join(project, 'hook-ran');
    const hook = path.join(project, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, `#!/bin/sh\ntouch "${ran}"\nexit 1\n`);
    spawnSync('chmod', ['+x', hook]);
    const started = startSessionCopy(project, 'run-hook', 'Change app');
    if (!started.ok) throw new Error(started.reason);
    writeFileSync(path.join(started.copy.path, 'app.txt'), 'changed\n');

    const ended = finishSessionCopy(project, started.copy, 'Change app');

    expect(ended.files).toEqual(['app.txt']);
    expect(existsSync(ran)).toBe(false);
  });

  it('reports a copy as in use while a run works in it, so it is not merged or deleted under the run', async () => {
    const started = startSessionCopy(project, 'run-busy', 'Work');
    if (!started.ok) throw new Error(started.reason);
    expect(await copyInUse(project, 'run-busy')).toBe(false);
    live.roots.add(realpathSync(started.copy.path));
    expect(await copyInUse(project, 'run-busy')).toBe(true);
    live.roots.clear();
  });

  it('names a git submodule that is empty in the copy, so the run is not left to guess why its tests fail', () => {
    const head = git(project, ['rev-parse', 'HEAD']).trim();
    writeFileSync(path.join(project, '.gitmodules'), '[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = https://example.invalid/lib.git\n');
    git(project, ['update-index', '--add', '--cacheinfo', `160000,${head},vendor/lib`]);
    git(project, ['add', '.gitmodules']);
    git(project, ['commit', '-q', '-m', 'submodule']);
    const started = startSessionCopy(project, 'run-submodule', 'Work');
    if (!started.ok) throw new Error(started.reason);
    expect(started.notBrought.join('\n')).toMatch(/vendor\/lib \(a git submodule/);
  });

  it('tells the run when the project folder has unsaved changes the copy does not have', () => {
    writeFileSync(path.join(project, 'app.txt'), 'edited but not committed\n');
    const started = startSessionCopy(project, 'run-unsaved', 'Work');
    if (!started.ok) throw new Error(started.reason);
    expect(started.notBrought.join('\n')).toMatch(/1 changed file in the project folder is not in this copy: app\.txt/);
    expect(readFileSync(path.join(started.copy.path, 'app.txt'), 'utf8')).toBe('base\n');
  });

  it('starts again after its copy folder was removed by hand', () => {
    const first = startSessionCopy(project, 'run-gone', 'Work');
    if (!first.ok) throw new Error(first.reason);
    rmSync(first.copy.path, { recursive: true, force: true });

    const again = startSessionCopy(project, 'run-gone', 'Work');

    expect(again.ok).toBe(true);
    if (again.ok) expect(existsSync(again.copy.path)).toBe(true);
  });
});

