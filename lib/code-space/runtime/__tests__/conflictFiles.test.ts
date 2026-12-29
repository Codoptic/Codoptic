import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashOf, kindOf, leftoverMarkers, saveFile, viewOf } from '@/lib/code-space/runtime/mergeFiles';

// Real temporary repositories: each test makes a merge that conflicts, then checks the conflict screen's file work on it.
const LABELS = { ours: 'main', theirs: 'branch' };
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'];
let dir: string;
let repo: string;

const git = (...args: string[]) => execFileSync('git', [...ID, '-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (file: string, body: string | Buffer) => writeFile(path.join(repo, file), body);

/** Commits `base`, then `ours` on main and `theirs` on a branch, and merges: each side may be null to delete the file on that side. */
async function conflicting(file: string, base: string | Buffer, ours: string | Buffer | null, theirs: string | Buffer | null) {
  await write(file, base);
  git('add', '--', file);
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'branch');
  if (theirs === null) git('rm', '-q', '--', file); else await write(file, theirs);
  if (theirs !== null) git('add', '--', file);
  git('commit', '-q', '-m', 'theirs');
  git('checkout', '-q', 'main');
  if (ours === null) git('rm', '-q', '--', file); else await write(file, ours);
  if (ours !== null) git('add', '--', file);
  git('commit', '-q', '-m', 'ours');
  try {
    git('merge', '--no-edit', 'branch');
  } catch {
    // The merge stops on the conflict; that is the point of these tests.
  }
}

async function fileBytes(file: string) {
  return readFile(path.join(repo, file));
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'conflict-files-'));
  repo = path.join(dir, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('conflict files', () => {
  it('keeps an underline heading (a line of equals signs) as text, not as a conflict boundary', async () => {
    await conflicting('doc.md', 'Title\n\nbody\n', 'Title\n=====\n\nours body\n', 'Title\n=====\n\ntheirs body\n');
    const view = viewOf(repo, 'doc.md', LABELS);
    expect(view.conflicts).toBe(1);
    const saved = saveFile(repo, 'doc.md', view.hash, { kind: 'choices', choices: [{ pick: 'ours' }] }, LABELS);
    expect(saved).toEqual({ ok: true });
    expect((await fileBytes('doc.md')).toString()).toBe('Title\n=====\n\nours body\n');
    expect(leftoverMarkers(repo, 'doc.md')).toBe(false);
  });

  it('keeps an equals-sign line that sits inside a conflict side', async () => {
    await conflicting('side.md', 'x\n', 'x\n=======\nours\n', 'x\ntheirs\n');
    const view = viewOf(repo, 'side.md', LABELS);
    expect(view.conflicts).toBe(1);
    expect(view.blocks[0]!.ours).toContain('=======');
    expect(saveFile(repo, 'side.md', view.hash, { kind: 'choices', choices: [{ pick: 'ours' }] }, LABELS)).toEqual({ ok: true });
    expect((await fileBytes('side.md')).toString()).toBe('x\n=======\nours\n');
  });

  it('finds a conflict in a CRLF file and keeps its line endings on save', async () => {
    await conflicting('win.txt', 'a\r\nb\r\n', 'a\r\nOURS\r\n', 'a\r\nTHEIRS\r\n');
    const view = viewOf(repo, 'win.txt', LABELS);
    expect(view.conflicts).toBe(1);
    expect(saveFile(repo, 'win.txt', view.hash, { kind: 'choices', choices: [{ pick: 'theirs' }] }, LABELS)).toEqual({ ok: true });
    expect((await fileBytes('win.txt')).toString()).toBe('a\r\nTHEIRS\r\n');
  });

  it('keeps marker text that a file about git contains, and does not count it as a leftover', async () => {
    await conflicting('guide.md', 'doc\n', 'doc\n<<<<<<< head\nuse this\n>>>>>>> branch\n', 'doc\nTHEIRS line\n');
    const view = viewOf(repo, 'guide.md', LABELS);
    expect(view.conflicts).toBe(1);
    expect(saveFile(repo, 'guide.md', view.hash, { kind: 'choices', choices: [{ pick: 'ours' }] }, LABELS)).toEqual({ ok: true });
    expect((await fileBytes('guide.md')).toString()).toBe('doc\n<<<<<<< head\nuse this\n>>>>>>> branch\n');
    expect(leftoverMarkers(repo, 'guide.md')).toBe(false);
  });

  it('keeps a file with no newline at the end exactly as chosen', async () => {
    await conflicting('end.txt', 'a\nb', 'a\nOURS', 'a\nTHEIRS');
    const view = viewOf(repo, 'end.txt', LABELS);
    expect(view.conflicts).toBe(1);
    expect(saveFile(repo, 'end.txt', view.hash, { kind: 'choices', choices: [{ pick: 'ours' }] }, LABELS)).toEqual({ ok: true });
    // git writes a conflict side with a line end, so the chosen line gets one too.
    expect((await fileBytes('end.txt')).toString()).toBe('a\nOURS\n');
  });

  it('reports a file deleted on one side and keeps the side that still has it', async () => {
    await conflicting('gone.txt', 'keep\n', null, 'changed\n');
    const view = viewOf(repo, 'gone.txt', LABELS);
    expect(view.kind).toBe('deleted_ours');
    expect(saveFile(repo, 'gone.txt', view.hash, { kind: 'deleted', keep: true }, LABELS)).toEqual({ ok: true });
    expect((await fileBytes('gone.txt')).toString()).toBe('changed\n');
  });

  it('takes a whole side of a binary file byte for byte', async () => {
    const base = Buffer.from([0, 1, 2, 3]);
    const ours = Buffer.from([0, 9, 9, 9]);
    const theirs = Buffer.from([0, 7, 7, 7]);
    await conflicting('blob.bin', base, ours, theirs);
    const view = viewOf(repo, 'blob.bin', LABELS);
    expect(view.kind).toBe('binary');
    expect(kindOf(repo, 'blob.bin')).toBe('binary');
    expect(saveFile(repo, 'blob.bin', view.hash, { kind: 'whole', side: 'theirs' }, LABELS)).toEqual({ ok: true });
    expect(await fileBytes('blob.bin')).toEqual(theirs);
  });

  it('refuses to finish a file that still holds a real conflict block', async () => {
    await conflicting('left.txt', 'a\n', 'a\nOURS\n', 'a\nTHEIRS\n');
    await write('left.txt', 'a\n<<<<<<< main\nOURS\n=======\nTHEIRS\n>>>>>>> branch\n');
    git('add', '--', 'left.txt');
    expect(leftoverMarkers(repo, 'left.txt')).toBe(true);
  });

  it('refuses a save when the file changed on disk after it was shown', async () => {
    await conflicting('moved.txt', 'a\n', 'a\nOURS\n', 'a\nTHEIRS\n');
    const view = viewOf(repo, 'moved.txt', LABELS);
    await write('moved.txt', 'hand edited\n');
    const outcome = saveFile(repo, 'moved.txt', view.hash, { kind: 'choices', choices: [{ pick: 'ours' }] }, LABELS);
    expect(outcome).toMatchObject({ ok: false, changed: true });
    expect((await fileBytes('moved.txt')).toString()).toBe('hand edited\n');
    await unlink(path.join(repo, 'moved.txt')).catch(() => undefined);
    expect(hashOf(Buffer.from('x'))).toHaveLength(64);
  });
});
