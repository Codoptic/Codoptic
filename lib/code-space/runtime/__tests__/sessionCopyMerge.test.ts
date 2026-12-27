import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyBranchFor, deleteSessionCopy, finishSessionCopy, mergeSessionCopy, sessionCopyStatus, startSessionCopy } from '../sessionCopy';
import { worktreePath } from '../worktreeManager';
import { copyIdFor } from '../sessionCopy';

let dir: string;
let project: string;
const saved = process.env.CODOPTIC_STATE_DIR;

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}
const commitFile = (file: string, text: string, message: string) => {
  writeFileSync(path.join(project, file), text);
  git(project, ['add', file]);
  git(project, ['commit', '-q', '-m', message]);
};

beforeEach(() => {
  // Under the working folder: the path guard refuses the system temp folder (/var on macOS) for runs, and it keeps the state there.
  dir = mkdtempSync(path.join(process.cwd(), '.tmp-session-merge-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  project = path.join(dir, 'project');
  mkdirSync(project);
  git(project, ['init', '-q', '-b', 'main']);
  commitFile('.gitignore', 'dist/\ncache-data/\n', 'ignore build output');
  commitFile('app.txt', 'one\ntwo\nthree\n', 'base');
});

afterEach(() => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** A conversation's run that writes one file in its copy, and saves it. */
function runInCopy(sessionId: string, file: string, text: string) {
  const started = startSessionCopy(project, sessionId);
  if (!started.ok) throw new Error(started.reason);
  writeFileSync(path.join(started.copy.path, file), text);
  const ended = finishSessionCopy(project, started.copy);
  expect(ended.problem).toBeUndefined();
  return started;
}

describe('merging a conversation copy back into the branch it started from', () => {
  it('merges a clean change into main, and brings the project folder up to it', () => {
    runInCopy('sess-clean', 'new.txt', 'from the copy\n');
    const result = mergeSessionCopy(project, 'sess-clean');
    expect(result).toMatchObject({ ok: true, into: 'main' });
    expect(readFileSync(path.join(project, 'new.txt'), 'utf8')).toBe('from the copy\n');
    expect(git(project, ['status', '--porcelain'])).toBe('');
    expect(git(project, ['rev-parse', 'main'])).toBe(git(project, ['rev-parse', 'HEAD']));
  });

  it('a conflict changes nothing in the project folder, and names the files', () => {
    runInCopy('sess-conflict', 'app.txt', 'one\nFROM COPY\nthree\n');
    commitFile('app.txt', 'one\nFROM MAIN\nthree\n', 'main edits the same line');
    const headBefore = git(project, ['rev-parse', 'HEAD']);
    const result = mergeSessionCopy(project, 'sess-conflict');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.conflicts).toEqual(['app.txt']);
    expect(result.reason).toMatch(/These files conflict: app\.txt/);
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(readFileSync(path.join(project, 'app.txt'), 'utf8')).toBe('one\nFROM MAIN\nthree\n');
    expect(existsSync(path.join(project, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(git(project, ['status', '--porcelain'])).toBe('');
  });

  it('refuses while the person has uncommitted changes to a file the merge would change, and keeps them', () => {
    runInCopy('sess-dirty', 'app.txt', 'one\nfrom copy\nthree\n');
    writeFileSync(path.join(project, 'app.txt'), 'one\nmy unsaved edit\nthree\n');
    const result = mergeSessionCopy(project, 'sess-dirty');
    expect(result).toMatchObject({ ok: false, dirty: ['app.txt'] });
    if (!result.ok) expect(result.reason).toMatch(/uncommitted changes in app\.txt would be changed/);
    expect(readFileSync(path.join(project, 'app.txt'), 'utf8')).toBe('one\nmy unsaved edit\nthree\n');
  });

  it('merges while the person has uncommitted changes in a file the merge does not touch, and keeps those', () => {
    runInCopy('sess-other', 'new.txt', 'copy only\n');
    writeFileSync(path.join(project, 'notes.txt'), 'my notes, not committed\n');
    const result = mergeSessionCopy(project, 'sess-other');
    expect(result.ok).toBe(true);
    expect(readFileSync(path.join(project, 'notes.txt'), 'utf8')).toBe('my notes, not committed\n');
    expect(readFileSync(path.join(project, 'new.txt'), 'utf8')).toBe('copy only\n');
  });

  it('leaves what the person staged staged, and saves the work under their own name', () => {
    git(project, ['config', 'user.name', 'Pat']);
    git(project, ['config', 'user.email', 'pat@example.test']);
    const started = runInCopy('sess-staged', 'new.txt', 'copy only\n');
    commitFile('notes.txt', 'first\n', 'notes');
    writeFileSync(path.join(project, 'notes.txt'), 'staged\n');
    git(project, ['add', 'notes.txt']);
    writeFileSync(path.join(project, 'notes.txt'), 'staged, then edited\n');
    expect(mergeSessionCopy(project, 'sess-staged').ok).toBe(true);
    expect(git(project, ['status', '--porcelain']).trim()).toBe('MM notes.txt');
    expect(git(project, ['show', ':notes.txt']).trim()).toBe('staged');
    expect(git(project, ['log', '-1', '--format=%an <%ae>', started.copy.branch]).trim()).toBe('Pat <pat@example.test>');
  });

  it('never overwrites an untracked file of the same name', () => {
    runInCopy('sess-untracked', 'new.txt', 'from the copy\n');
    writeFileSync(path.join(project, 'new.txt'), 'mine, never added\n');
    const head = git(project, ['rev-parse', 'HEAD']);
    expect(mergeSessionCopy(project, 'sess-untracked').ok).toBe(false);
    expect(readFileSync(path.join(project, 'new.txt'), 'utf8')).toBe('mine, never added\n');
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(head);
  });

  it('refuses when the project folder is on another branch, and says which to switch to', () => {
    runInCopy('sess-branch', 'new.txt', 'x\n');
    git(project, ['switch', '-q', '-c', 'other']);
    const result = mergeSessionCopy(project, 'sess-branch');
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.reason).toMatch(/is on other\. Switch it to main first/);
  });
});

describe('the copy after its runs', () => {
  it('a follow-up run goes on in the same copy, with the earlier work in it', () => {
    runInCopy('sess-follow', 'first.txt', 'first run\n');
    const second = startSessionCopy(project, 'sess-follow');
    if (!second.ok) throw new Error(second.reason);
    expect(second.copy.branch).toBe(copyBranchFor('sess-follow'));
    expect(second.copy.path).toBe(worktreePath(project, copyIdFor('sess-follow')));
    expect(readFileSync(path.join(second.copy.path, 'first.txt'), 'utf8')).toBe('first run\n');
    expect(second.from).toBe('main');
    expect(existsSync(path.join(project, 'first.txt'))).toBe(false);
    finishSessionCopy(project, second.copy);
  });

  it('reports the changes on the branch and whether the folder is still kept', () => {
    runInCopy('sess-status', 'new.txt', 'a\nb\n');
    const status = sessionCopyStatus(project, 'sess-status');
    expect(status).toMatchObject({ branch: copyBranchFor('sess-status'), from: 'main', folderKept: false });
    expect(status?.changes).toEqual([{ file: 'new.txt', added: 2, deleted: 0 }]);
  });

  it('deleting a copy that holds an unsaved ignored file asks first, and keeps the branch', () => {
    const started = startSessionCopy(project, 'sess-del');
    if (!started.ok) throw new Error(started.reason);
    mkdirSync(path.join(started.copy.path, 'cache-data'));
    writeFileSync(path.join(started.copy.path, 'cache-data', 'out.bin'), 'kept\n');
    finishSessionCopy(project, started.copy);
    const asked = deleteSessionCopy(project, 'sess-del');
    expect(asked).toMatchObject({ ok: false, needsConfirm: true });
    expect(existsSync(worktreePath(project, copyIdFor('sess-del')))).toBe(true);
    const done = deleteSessionCopy(project, 'sess-del', { force: true });
    expect(done).toMatchObject({ ok: true, removed: true, branchKept: copyBranchFor('sess-del') });
    expect(existsSync(worktreePath(project, copyIdFor('sess-del')))).toBe(false);
    expect(git(project, ['branch', '--list', copyBranchFor('sess-del')])).toContain('codoptic/');
  });

  it('says which unsaved changes in the project folder are not in the copy', () => {
    runInCopy('sess-unsaved', 'new.txt', 'x\n');
    writeFileSync(path.join(project, 'app.txt'), 'edited but not saved\n');
    writeFileSync(path.join(project, 'draft.md'), 'not committed\n');
    expect(sessionCopyStatus(project, 'sess-unsaved')?.notInCopy).toEqual(['app.txt', 'draft.md']);
  });
});
