import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { conflictCount, hashOf, renderResolved, splitConflicts } from '../mergeFiles';
import { runScreen, type ScreenDeps } from '../mergeConflictScreen';
import { mergeSessionCopy, startSessionCopy, copyMergeId, openCopyMergeRoot, copyRecordFor } from '../sessionCopy';
import { worktreePath } from '../worktreeManager';

// Real git in throwaway folders: the conflict screen's parsing, saves, cancel and continue, for a merge in the project's folder
// and a copy's merge held open for the screen. Nothing here touches a real project.
let dir: string;
let repo: string;
const pass: ScreenDeps = { checks: async () => ({ ok: true, output: '' }), agent: async () => ({ ok: true }) };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const read = (file: string) => readFileSync(path.join(repo, file), 'utf8');

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'conflict-screen-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  repo = path.join(dir, 'project');
  git(dir, 'init', '-q', '-b', 'main', repo);
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n');
  await writeFile(path.join(repo, 'shared.txt'), 'one\na\nb\nc\nd\nthree\n');
  await writeFile(path.join(repo, 'gone.txt'), 'keep me\n');
  await writeFile(path.join(repo, 'pic.bin'), Buffer.from([0, 1, 2, 3]));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  delete process.env.CODOPTIC_STATE_DIR;
});

/** A merge of `feature` into main that conflicts in shared.txt (two blocks), pic.bin (binary) and gone.txt (deleted on feature). */
async function conflictingMerge(): Promise<void> {
  git(repo, 'checkout', '-q', '-b', 'feature');
  await writeFile(path.join(repo, 'shared.txt'), 'ONE-feature\na\nb\nc\nd\nTHREE-feature\n');
  await writeFile(path.join(repo, 'pic.bin'), Buffer.from([0, 9, 9]));
  git(repo, 'rm', '-q', 'gone.txt');
  git(repo, 'commit', '-q', '-am', 'feature');
  git(repo, 'checkout', '-q', 'main');
  await writeFile(path.join(repo, 'shared.txt'), 'ONE-main\na\nb\nc\nd\nTHREE-main\n');
  await writeFile(path.join(repo, 'pic.bin'), Buffer.from([0, 7, 7]));
  await writeFile(path.join(repo, 'gone.txt'), 'changed here\n');
  git(repo, 'commit', '-q', '-am', 'main');
  expect(() => git(repo, 'merge', '--no-edit', 'feature')).toThrow();
}

describe('conflict markers', () => {
  it('splits two conflicts and renders the choices', () => {
    const text = 'top\n<<<<<<< ours\nA\n=======\nB\n>>>>>>> theirs\nmiddle\n<<<<<<< ours\nC\n||||||| base\nbase\n=======\nD\n>>>>>>> theirs\nend\n';
    const pieces = splitConflicts(text);
    expect(conflictCount(pieces)).toBe(2);
    expect(renderResolved(pieces, [{ pick: 'theirs' }, { pick: 'both' }]).text).toBe('top\nB\nmiddle\nC\nD\nend\n');
    expect(renderResolved(pieces, [{ pick: 'manual', text: 'X\nY' }, { pick: 'ours' }])).toEqual({ text: 'top\nX\nY\nmiddle\nC\nend\n', open: 0 });
    expect(renderResolved(pieces, [{ pick: 'ours' }]).open).toBe(1);
  });

  it('keeps an unclosed marker as plain text so nothing is lost', () => {
    const text = 'a\n<<<<<<< ours\nb\n';
    expect(renderResolved(splitConflicts(text), []).text).toBe(text);
  });
});

describe('a merge in the project folder', () => {
  it('lists the conflicted files with both sides and saves a choice per conflict', async () => {
    await conflictingMerge();
    const state = await runScreen(repo, { kind: 'folder' }, { action: 'state' }, pass);
    if (!state.ok) throw new Error(state.reason);
    expect(state.operation).toBe('merge');
    const shared = state.files.find((file) => file.path === 'shared.txt')!;
    expect(shared).toMatchObject({ kind: 'text', conflicts: 2 });
    expect(shared.blocks[0]).toMatchObject({ ours: 'ONE-main', theirs: 'ONE-feature' });
    expect(state.files.find((file) => file.path === 'pic.bin')!.kind).toBe('binary');
    expect(state.files.find((file) => file.path === 'gone.txt')!.kind).toBe('deleted_theirs');

    const incomplete = await runScreen(repo, { kind: 'folder' }, { action: 'save', path: 'shared.txt', hash: shared.hash, how: { kind: 'choices', choices: [{ pick: 'ours' }, undefined] } }, pass);
    expect(incomplete.ok).toBe(false);
    const saved = await runScreen(repo, { kind: 'folder' }, { action: 'save', path: 'shared.txt', hash: shared.hash, how: { kind: 'choices', choices: [{ pick: 'ours' }, { pick: 'manual', text: 'THREE-both' }] } }, pass);
    expect(saved.ok).toBe(true);
    expect(read('shared.txt')).toBe('ONE-main\na\nb\nc\nd\nTHREE-both\n');
    expect(git(repo, 'diff', '--name-only', '--diff-filter=U')).not.toContain('shared.txt');
  });

  it('never overwrites a file that changed on disk since it was shown', async () => {
    await conflictingMerge();
    const shown = await runScreen(repo, { kind: 'folder' }, { action: 'state' }, pass);
    const hash = shown.ok ? shown.files.find((file) => file.path === 'shared.txt')!.hash : '';
    await writeFile(path.join(repo, 'shared.txt'), 'the person typed this\n');
    const reply = await runScreen(repo, { kind: 'folder' }, { action: 'save', path: 'shared.txt', hash, how: { kind: 'whole', side: 'theirs' } }, pass);
    expect(reply).toMatchObject({ ok: false, changed: true });
    expect(read('shared.txt')).toBe('the person typed this\n');
    expect(reply.ok === false && reply.files?.find((file) => file.path === 'shared.txt')?.blocks).toEqual([]);
  });

  it('takes a whole side for a binary file, and keeps a file one side deleted', async () => {
    await conflictingMerge();
    const state = await runScreen(repo, { kind: 'folder' }, { action: 'state' }, pass);
    if (!state.ok) throw new Error(state.reason);
    const binary = state.files.find((file) => file.path === 'pic.bin')!;
    const bin = await runScreen(repo, { kind: 'folder' }, { action: 'save', path: 'pic.bin', hash: binary.hash, how: { kind: 'whole', side: 'theirs' } }, pass);
    expect(bin.ok).toBe(true);
    expect(readFileSync(path.join(repo, 'pic.bin'))).toEqual(Buffer.from([0, 9, 9]));
    const gone = state.files.find((file) => file.path === 'gone.txt')!;
    const kept = await runScreen(repo, { kind: 'folder' }, { action: 'save', path: 'gone.txt', hash: gone.hash, how: { kind: 'deleted', keep: true } }, pass);
    expect(kept.ok).toBe(true);
    expect(read('gone.txt')).toBe('changed here\n');
  });

  it('cancel puts the branch back exactly as before the merge', async () => {
    await conflictingMerge();
    const before = git(repo, 'rev-parse', 'HEAD');
    const cancelled = await runScreen(repo, { kind: 'folder' }, { action: 'cancel' }, pass);
    expect(cancelled.ok).toBe(true);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(existsSync(path.join(repo, '.git', 'MERGE_HEAD'))).toBe(false);
  });

  it('continue refuses while a conflict is open and commits once every file is settled', async () => {
    await conflictingMerge();
    const refused = await runScreen(repo, { kind: 'folder' }, { action: 'continue' }, pass);
    expect(refused.ok).toBe(false);
    const state = await runScreen(repo, { kind: 'folder' }, { action: 'state' }, pass);
    if (!state.ok) throw new Error(state.reason);
    for (const file of state.files) {
      const how = file.kind === 'text' ? { kind: 'choices' as const, choices: file.blocks.map(() => ({ pick: 'theirs' as const })) } : file.kind === 'binary' ? { kind: 'whole' as const, side: 'ours' as const } : { kind: 'deleted' as const, keep: false };
      const saved = await runScreen(repo, { kind: 'folder' }, { action: 'save', path: file.path, hash: file.hash, how }, pass);
      expect(saved.ok).toBe(true);
    }
    const done = await runScreen(repo, { kind: 'folder' }, { action: 'continue' }, pass);
    expect(done).toMatchObject({ ok: true, done: true });
    expect(git(repo, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3);
  });
});

describe('a rebase in the project folder', () => {
  it('opens on a rebase conflict, cancel restores the branch, and a settled rebase continues to the end', async () => {
    git(repo, 'checkout', '-q', '-b', 'topic');
    await writeFile(path.join(repo, 'shared.txt'), 'ONE-topic\na\nb\nc\nd\nthree\n');
    git(repo, 'commit', '-q', '-am', 'topic');
    git(repo, 'checkout', '-q', 'main');
    await writeFile(path.join(repo, 'shared.txt'), 'ONE-main\na\nb\nc\nd\nthree\n');
    git(repo, 'commit', '-q', '-am', 'main');
    git(repo, 'checkout', '-q', 'topic');
    expect(() => git(repo, 'rebase', 'main')).toThrow();
    const before = git(repo, 'rev-parse', 'topic');
    const state = await runScreen(repo, { kind: 'folder' }, { action: 'state' }, pass);
    if (!state.ok) throw new Error(state.reason);
    expect(state.operation).toBe('rebase');
    expect(state.files[0]).toMatchObject({ path: 'shared.txt', kind: 'text', conflicts: 1 });
    // A rebase is cancelled back to the topic branch as it was.
    const cancelled = await runScreen(repo, { kind: 'folder' }, { action: 'cancel' }, pass);
    expect(cancelled.ok).toBe(true);
    expect(git(repo, 'rev-parse', 'topic')).toBe(before);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    // Redo it and settle it: the rebase finishes on the topic branch.
    expect(() => git(repo, 'rebase', 'main')).toThrow();
    const again = await runScreen(repo, { kind: 'folder' }, { action: 'state' }, pass);
    if (!again.ok) throw new Error(again.reason);
    const saved = await runScreen(repo, { kind: 'folder' }, { action: 'save', path: 'shared.txt', hash: again.files[0]!.hash, how: { kind: 'choices', choices: [{ pick: 'manual', text: 'ONE-both' }] } }, pass);
    expect(saved.ok).toBe(true);
    const done = await runScreen(repo, { kind: 'folder' }, { action: 'continue' }, pass);
    expect(done).toMatchObject({ ok: true, done: true });
    expect(read('shared.txt')).toBe('ONE-both\na\nb\nc\nd\nthree\n');
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('topic');
  });
});

describe('a copy merge held open for the screen', () => {
  async function copyWithConflict(sessionId: string): Promise<string> {
    const start = startSessionCopy(repo, sessionId, 'Tidy the file');
    if (!start.ok) throw new Error(start.reason);
    await writeFile(path.join(start.copy.path, 'shared.txt'), 'ONE-copy\na\nb\nc\nd\nTHREE-copy\n');
    git(start.copy.path, 'commit', '-q', '-am', 'copy change');
    await writeFile(path.join(repo, 'shared.txt'), 'ONE-main\na\nb\nc\nd\nTHREE-main\n');
    git(repo, 'commit', '-q', '-am', 'main change');
    return start.copy.branch;
  }

  it('keeps the merge open on conflict, settles it, and moves the project branch once finished', async () => {
    const branch = await copyWithConflict('sess-keep');
    const outcome = mergeSessionCopy(repo, 'sess-keep', { keepOnConflict: true });
    expect(outcome).toMatchObject({ ok: false, open: true, conflicts: ['shared.txt'] });
    expect(openCopyMergeRoot(repo, 'sess-keep')).toBe(worktreePath(repo, copyMergeId('sess-keep')));
    const target = { kind: 'copy' as const, sessionId: 'sess-keep' };
    const state = await runScreen(repo, target, { action: 'state' }, pass);
    if (!state.ok) throw new Error(state.reason);
    expect(state.labels).toEqual({ ours: 'main', theirs: branch });
    const shared = state.files[0]!;
    const saved = await runScreen(repo, target, { action: 'save', path: 'shared.txt', hash: shared.hash, how: { kind: 'choices', choices: [{ pick: 'theirs' }, { pick: 'theirs' }] } }, pass);
    expect(saved.ok).toBe(true);
    const done = await runScreen(repo, target, { action: 'continue' }, pass);
    expect(done).toMatchObject({ ok: true, done: true });
    expect(read('shared.txt')).toBe('ONE-copy\na\nb\nc\nd\nTHREE-copy\n');
    expect(existsSync(worktreePath(repo, copyMergeId('sess-keep')))).toBe(false);
    expect(copyRecordFor(repo, 'sess-keep')?.mergedAt).toBeGreaterThan(0);
  });

  it('cancel drops the scratch merge and leaves the project folder untouched', async () => {
    await copyWithConflict('sess-cancel');
    mergeSessionCopy(repo, 'sess-cancel', { keepOnConflict: true });
    const before = git(repo, 'rev-parse', 'HEAD');
    const cancelled = await runScreen(repo, { kind: 'copy', sessionId: 'sess-cancel' }, { action: 'cancel' }, pass);
    expect(cancelled.ok).toBe(true);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(existsSync(worktreePath(repo, copyMergeId('sess-cancel')))).toBe(false);
    expect(readFileSync(path.join(repo, 'shared.txt'), 'utf8')).toBe('ONE-main\na\nb\nc\nd\nTHREE-main\n');
  });

  it('hashes a file the same way the screen does', () => {
    expect(hashOf(Buffer.from('x'))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps the output of a failing git command on the error, so the test run prints nothing', () => {
    let failure: unknown;
    try {
      git(repo, 'rev-parse', 'no-such-ref-for-this-test');
    } catch (error) {
      failure = error;
    }
    expect(String((failure as { stderr?: unknown }).stderr ?? '')).toContain('no-such-ref-for-this-test');
  });
});
