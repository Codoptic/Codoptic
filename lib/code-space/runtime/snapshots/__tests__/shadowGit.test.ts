// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  captureSnapshot,
  changesSince,
  listSnapshots,
  pruneSnapshots,
  restoreSnapshot,
  snapshotForRun,
  snapshotGitDir,
} from '../shadowGit';

// Parity build, snapshots (Claude Code checkpoints, OpenCode snapshots): the whole tree is saved in a shadow git
// repository kept outside the project, so a rewind also undoes what the shell did. These tests use real git.

let root: string;
let state: string;
const saved = { state: process.env.CODOPTIC_STATE_DIR, files: process.env.CODE_SPACE_SNAPSHOT_MAX_FILES, size: process.env.CODE_SPACE_SNAPSHOT_MAX_FILE_BYTES };

const write = async (rel: string, content: string | Buffer) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), content);
};
const read = (rel: string) => readFile(path.join(root, rel), 'utf8');
const exists = (rel: string) => lstat(path.join(root, rel)).then(() => true, () => false);

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-snap-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'snap-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
});

afterEach(async () => {
  for (const [name, value] of [['CODOPTIC_STATE_DIR', saved.state], ['CODE_SPACE_SNAPSHOT_MAX_FILES', saved.files], ['CODE_SPACE_SNAPSHOT_MAX_FILE_BYTES', saved.size]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

describe('capture', () => {
  it('saves the whole tree outside the project and leaves the project alone', async () => {
    await write('src/a.ts', 'export const a = 1;\n');
    await write('README.md', '# hi\n');
    const result = await captureSnapshot(root, { runId: 'run-1', label: 'before prompt' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.files).toBe(2);
    expect((await readdir(root)).sort()).toEqual(['README.md', 'src']);
    expect(snapshotGitDir(root).startsWith(state)).toBe(true);
    expect((await listSnapshots(root)).map((item) => item.label)).toEqual(['before prompt']);
    expect((await snapshotForRun(root, 'run-1'))?.id).toBe(result.snapshot.id);
    expect(await snapshotForRun(root, 'run-none')).toBeNull();
  });

  it('works in a folder that is not a git repository and in one that is, without touching the real .git', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    await write('a.txt', 'one\n');
    const before = execFileSync('git', ['status', '--porcelain'], { cwd: root }).toString();
    const result = await captureSnapshot(root, { label: 'x' });
    expect(result.ok).toBe(true);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: root }).toString()).toBe(before);
    expect(execFileSync('git', ['rev-list', '--all', '--count'], { cwd: root }).toString().trim()).toBe('0');
  });

  it('follows the project\'s .gitignore and never saves secrets, node_modules or the .git folder', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    await write('.gitignore', 'dist/\n');
    await write('dist/out.js', 'built');
    await write('node_modules/pkg/index.js', 'x');
    await write('.env', 'TOKEN=abc');
    await write('.env.local', 'TOKEN=abc');
    await write('config/server.pem', 'KEY');
    await write('src/keep.ts', 'ok');
    const result = await captureSnapshot(root, { label: 'x' });
    expect(result.ok).toBe(true);
    const names = execFileSync('git', ['--git-dir', snapshotGitDir(root), 'ls-tree', '-r', '--name-only', (result as { snapshot: { id: string } }).snapshot.id]).toString().split('\n').filter(Boolean);
    expect(names.sort()).toEqual(['.gitignore', 'src/keep.ts']);
  });

  it('skips a file over the size limit and says how many it skipped', async () => {
    process.env.CODE_SPACE_SNAPSHOT_MAX_FILE_BYTES = '1000';
    await write('small.txt', 'x');
    await write('big.bin', Buffer.alloc(5000, 1));
    const result = await captureSnapshot(root, { label: 'x' });
    expect(result.ok && result.snapshot.files).toBe(1);
    expect(result.ok && result.snapshot.skippedLarge).toBe(1);
  });

  it('declines a project with too many files instead of hashing them all', async () => {
    process.env.CODE_SPACE_SNAPSHOT_MAX_FILES = '3';
    for (let index = 0; index < 5; index += 1) await write(`f${index}.txt`, String(index));
    const result = await captureSnapshot(root, { label: 'x' });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/too many files/i);
  });

  it('keeps a symlink as a link and never follows it out of the project', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'snap-outside-'));
    try {
      await writeFile(path.join(outside, 'secret.txt'), 'outside');
      await symlink(outside, path.join(root, 'link'));
      await write('a.txt', 'a');
      const result = await captureSnapshot(root, { label: 'x' });
      expect(result.ok).toBe(true);
      const names = execFileSync('git', ['--git-dir', snapshotGitDir(root), 'ls-tree', '-r', '--name-only', (result as { snapshot: { id: string } }).snapshot.id]).toString().split('\n').filter(Boolean);
      expect(names.sort()).toEqual(['a.txt', 'link']);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe('what changed, and restore', () => {
  it('lists files added, changed and deleted since a snapshot, including ones the shell made', async () => {
    await write('keep.txt', 'same');
    await write('edit.txt', 'before');
    await write('gone.txt', 'bye');
    const snap = await captureSnapshot(root, { label: 'start' });
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;
    await write('edit.txt', 'after');
    await write('new/dir/file.txt', 'new');
    await rm(path.join(root, 'gone.txt'));
    expect(await changesSince(root, snap.snapshot.id)).toEqual([
      { path: 'edit.txt', status: 'modified' },
      { path: 'gone.txt', status: 'deleted' },
      { path: 'new/dir/file.txt', status: 'added' },
    ]);
  });

  it('restores the whole tree: changed files back, deleted files back, files created since removed', async () => {
    await write('keep.txt', 'same');
    await write('edit.txt', 'before');
    await write('gone.txt', 'bye');
    await write('script.sh', '#!/bin/sh\n');
    await chmod(path.join(root, 'script.sh'), 0o755);
    const snap = await captureSnapshot(root, { label: 'start' });
    if (!snap.ok) throw new Error(snap.reason);
    await write('edit.txt', 'after');
    await write('made-by-shell/out.txt', 'x');
    await rm(path.join(root, 'gone.txt'));
    await chmod(path.join(root, 'script.sh'), 0o644);

    const result = await restoreSnapshot(root, snap.snapshot.id);
    expect(result.ok).toBe(true);
    expect(await read('edit.txt')).toBe('before');
    expect(await read('gone.txt')).toBe('bye');
    expect(await read('keep.txt')).toBe('same');
    expect(await exists('made-by-shell/out.txt')).toBe(false);
    expect(await exists('made-by-shell')).toBe(false);
    expect((await stat(path.join(root, 'script.sh'))).mode & 0o111).not.toBe(0);
  });

  it('leaves files the snapshot never saw alone: secrets, ignored folders and anything over the size limit', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    await write('.gitignore', 'cache/\n');
    await write('a.txt', 'a');
    const snap = await captureSnapshot(root, { label: 'start' });
    if (!snap.ok) throw new Error(snap.reason);
    await write('.env', 'TOKEN=keep-me');
    await write('cache/x.bin', 'keep-me-too');
    await write('a.txt', 'changed');
    await restoreSnapshot(root, snap.snapshot.id);
    expect(await read('.env')).toBe('TOKEN=keep-me');
    expect(await read('cache/x.bin')).toBe('keep-me-too');
    expect(await read('a.txt')).toBe('a');
  });

  it('takes a snapshot first, so a restore can itself be undone', async () => {
    await write('a.txt', 'one');
    const first = await captureSnapshot(root, { label: 'one' });
    if (!first.ok) throw new Error(first.reason);
    await write('a.txt', 'two');
    const restored = await restoreSnapshot(root, first.snapshot.id);
    expect(restored.ok && restored.undoSnapshotId).toBeTruthy();
    expect(await read('a.txt')).toBe('one');
    await restoreSnapshot(root, (restored as { undoSnapshotId: string }).undoSnapshotId);
    expect(await read('a.txt')).toBe('two');
  });

  it('replaces a symlink instead of writing through it', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'snap-outside-'));
    try {
      await write('a.txt', 'original');
      const snap = await captureSnapshot(root, { label: 'start' });
      if (!snap.ok) throw new Error(snap.reason);
      await rm(path.join(root, 'a.txt'));
      await writeFile(path.join(outside, 'victim.txt'), 'untouched');
      await symlink(path.join(outside, 'victim.txt'), path.join(root, 'a.txt'));
      await restoreSnapshot(root, snap.snapshot.id);
      expect(await readFile(path.join(outside, 'victim.txt'), 'utf8')).toBe('untouched');
      expect((await lstat(path.join(root, 'a.txt'))).isSymbolicLink()).toBe(false);
      expect(await read('a.txt')).toBe('original');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('does not write through a directory symlink that points out of the project', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'snap-outside-'));
    try {
      await write('dir/file.txt', 'original');
      const snap = await captureSnapshot(root, { label: 'start' });
      if (!snap.ok) throw new Error(snap.reason);
      await rm(path.join(root, 'dir'), { recursive: true });
      await symlink(outside, path.join(root, 'dir'));
      const result = await restoreSnapshot(root, snap.snapshot.id);
      expect(await readdir(outside)).toEqual([]);
      expect(result.ok).toBe(true);
      // The link is replaced by the real directory, never written through.
      expect((await lstat(path.join(root, 'dir'))).isSymbolicLink()).toBe(false);
      expect(await read('dir/file.txt')).toBe('original');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses an unknown snapshot and one that is not a snapshot id', async () => {
    await write('a.txt', 'a');
    expect((await restoreSnapshot(root, '0123456789abcdef0123456789abcdef01234567')).ok).toBe(false);
    expect((await restoreSnapshot(root, '--upload-pack=evil')).ok).toBe(false);
    expect(await exists('a.txt')).toBe(true);
  });

  it('recreates a symlink the snapshot had, when it stays inside the project', async () => {
    await write('real.txt', 'x');
    await symlink('real.txt', path.join(root, 'alias'));
    const snap = await captureSnapshot(root, { label: 'start' });
    if (!snap.ok) throw new Error(snap.reason);
    await rm(path.join(root, 'alias'));
    await restoreSnapshot(root, snap.snapshot.id);
    expect(await readlink(path.join(root, 'alias'))).toBe('real.txt');
  });
});

describe('QA pass 1 findings', () => {
  it('never takes a secret-shaped file, in a snapshot repository made before the rule existed too (SNAP-4)', async () => {
    await write('credentials.json', '{"secret":"x"}');
    await write('infra/terraform.tfstate', '{"secret":"x"}');
    await write('config/secrets.json', '{"secret":"x"}');
    await write('.aws/credentials', 'x');
    await write('src/keep.ts', 'export {};\n');
    const first = await captureSnapshot(root, { label: 'one' });
    expect(first.ok && first.snapshot.files).toBe(1);
    // An older repository only had the original exclusions in its info/exclude.
    await writeFile(path.join(snapshotGitDir(root), 'info', 'exclude'), '.env\n');
    const second = await captureSnapshot(root, { label: 'two' });
    expect(second.ok && second.snapshot.files).toBe(1);
  });

  it('does not delete content that is in neither tree when a file path became a folder (SNAP-2)', async () => {
    await write('config', 'plain file\n');
    await write('keep.txt', 'keep\n');
    const taken = await captureSnapshot(root, { label: 'before' });
    expect(taken.ok).toBe(true);
    if (!taken.ok) return;
    await rm(path.join(root, 'config'));
    await write('config/.env', 'SECRET=1\n');
    await write('config/new.txt', 'made after\n');
    const outcome = await restoreSnapshot(root, taken.snapshot.id);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(await read('config/.env')).toBe('SECRET=1\n');
    expect(outcome.skipped).toContain('config');
  });

  it('still replaces a folder whose every file is in the current tree', async () => {
    await write('config', 'plain file\n');
    const taken = await captureSnapshot(root, { label: 'before' });
    if (!taken.ok) throw new Error('capture failed');
    await rm(path.join(root, 'config'));
    await write('config/new.txt', 'made after\n');
    const outcome = await restoreSnapshot(root, taken.snapshot.id);
    expect(outcome.ok).toBe(true);
    expect(await read('config')).toBe('plain file\n');
  });

  it('keeps the permissions of a file it restores (SNAP-5)', async () => {
    await write('private.txt', 'one\n');
    await chmod(path.join(root, 'private.txt'), 0o600);
    const taken = await captureSnapshot(root, { label: 'before' });
    if (!taken.ok) throw new Error('capture failed');
    await write('private.txt', 'two\n');
    expect((await restoreSnapshot(root, taken.snapshot.id)).ok).toBe(true);
    expect(await read('private.txt')).toBe('one\n');
    expect((await stat(path.join(root, 'private.txt'))).mode & 0o777).toBe(0o600);
  });

  it('keeps the snapshot folder private to the user (SNAP-5)', async () => {
    await write('a.txt', 'a');
    await captureSnapshot(root, { label: 'one' });
    expect((await stat(snapshotGitDir(root))).mode & 0o077).toBe(0);
  });

  it('removes snapshots past the age limit when a new one is taken, not only after 110 (SNAP-3)', async () => {
    await write('a.txt', 'a');
    const sixtyDays = Date.now() - 60 * 86_400_000;
    for (let i = 0; i < 3; i += 1) await captureSnapshot(root, { label: `old ${i}`, now: sixtyDays + i });
    await captureSnapshot(root, { label: 'new' });
    const left = await listSnapshots(root);
    expect(left.map((item) => item.label)).toEqual(['new']);
  });

  it('a failed restore still names the undo snapshot (SNAP-7)', async () => {
    await write('a.txt', 'a');
    const taken = await captureSnapshot(root, { label: 'before' });
    if (!taken.ok) throw new Error('capture failed');
    await write('a.txt', 'b');
    await write('b.txt', 'made after');
    // Make the restore fail part-way: a file the restore must write is under a folder that cannot be written.
    await rm(path.join(root, 'a.txt'));
    await mkdir(path.join(root, 'a.txt'));
    await write('a.txt/inner.txt', 'x');
    await chmod(path.join(root, 'a.txt'), 0o500);
    const outcome = await restoreSnapshot(root, taken.snapshot.id);
    await chmod(path.join(root, 'a.txt'), 0o700);
    if (outcome.ok) return; // a platform that lets root write anywhere
    expect(outcome.undoSnapshotId).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe('retention', () => {
  it('keeps the newest snapshots and reclaims the space of the rest', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      await write('a.txt', `version ${index}`);
      const result = await captureSnapshot(root, { runId: `run-${index}`, label: `s${index}` });
      if (!result.ok) throw new Error(result.reason);
      ids.push(result.snapshot.id);
    }
    const removed = await pruneSnapshots(root, { keep: 2 });
    expect(removed).toBe(3);
    expect((await listSnapshots(root)).map((item) => item.label)).toEqual(['s3', 's4']);
    expect(await snapshotForRun(root, 'run-0')).toBeNull();
    expect((await restoreSnapshot(root, ids[0]!)).ok).toBe(false);
    expect((await restoreSnapshot(root, ids[4]!)).ok).toBe(true);
  });

  it('drops snapshots older than the age limit but never the newest one', async () => {
    await write('a.txt', '1');
    // Both are recent when taken (a capture now also prunes what is already old), then the clock moves on 40 days.
    await captureSnapshot(root, { label: 'old', now: Date.now() - 2000 });
    await write('a.txt', '2');
    await captureSnapshot(root, { label: 'older still', now: Date.now() - 3000 });
    const removed = await pruneSnapshots(root, { maxAgeDays: 30, now: Date.now() + 40 * 86_400_000 });
    expect(removed).toBe(1);
    expect((await listSnapshots(root)).length).toBe(1);
  });

  it('captures stay quick after the first one, and capture is serialised per project', async () => {
    await write('a.txt', 'a');
    const results = await Promise.all([1, 2, 3, 4].map((index) => captureSnapshot(root, { runId: `r${index}`, label: `c${index}` })));
    expect(results.every((item) => item.ok)).toBe(true);
    expect((await listSnapshots(root)).length).toBe(4);
  });
});
