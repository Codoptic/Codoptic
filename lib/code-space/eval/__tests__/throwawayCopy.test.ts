// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inThrowawayCopy } from '../throwawayCopy';

let project: string;
let state: string;
let previousState: string | undefined;

const git = (args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' });
const porcelain = () => git(['status', '--porcelain']);

beforeEach(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), 'cs-copy-project-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'cs-copy-state-'));
  previousState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.invalid']);
  git(['config', 'user.name', 'Test']);
  await mkdir(path.join(project, 'src'));
  writeFileSync(path.join(project, 'src', 'index.txt'), 'original\n');
  git(['add', 'src/index.txt']);
  git(['commit', '-q', '-m', 'start']);
  // A person's own uncommitted work, which the copy must not touch.
  writeFileSync(path.join(project, 'src', 'index.txt'), 'the person is editing\n');
  writeFileSync(path.join(project, 'notes.txt'), 'untracked\n');
});

afterEach(async () => {
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  await rm(project, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

describe('throwaway copy for a compare', () => {
  it('runs in a copy and leaves the project git status exactly as it was', async () => {
    const before = porcelain();
    let seenDir = '';
    await inThrowawayCopy(project, async (dir) => {
      seenDir = dir;
      expect(existsSync(path.join(dir, 'src', 'index.txt'))).toBe(true);
      writeFileSync(path.join(dir, 'src', 'index.txt'), 'the copy changed this\n');
      writeFileSync(path.join(dir, 'created-by-run.txt'), 'new\n');
    });
    expect(porcelain()).toBe(before);
    expect(await readFile(path.join(project, 'src', 'index.txt'), 'utf8')).toBe('the person is editing\n');
    expect(existsSync(path.join(project, 'created-by-run.txt'))).toBe(false);
    expect(seenDir).not.toBe('');
    expect(existsSync(seenDir)).toBe(false);
  });

  it('removes the copy even when the run throws', async () => {
    let seenDir = '';
    await expect(
      inThrowawayCopy(project, async (dir) => {
        seenDir = dir;
        throw new Error('model stopped');
      }),
    ).rejects.toThrow('model stopped');
    expect(existsSync(seenDir)).toBe(false);
    expect(porcelain()).toContain('notes.txt');
  });

  it('a skill test with no project files runs in an empty folder that is removed afterwards', async () => {
    let seenDir = '';
    await inThrowawayCopy(null, async (dir) => {
      seenDir = dir;
      expect(existsSync(path.join(dir, 'src'))).toBe(false);
    });
    expect(seenDir).not.toBe('');
    expect(existsSync(seenDir)).toBe(false);
  });
});
