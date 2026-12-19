import { mkdtemp, mkdir, readdir, rm, symlink, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listRewinds, recordRewindSnapshot, restoreRewindFiles, type RewindSnapshot } from '../rewindStore';

// Long-horizon audit, group B (rewind): a restore may write only inside the project root, and each run keeps a
// bounded number of snapshots.

let base: string;
let root: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'rewind-'));
  root = path.join(base, 'project');
  await mkdir(root, { recursive: true });
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function snapshot(runId: string, files: Record<string, string>, createdAt = 1): RewindSnapshot {
  return { id: `${runId}-${createdAt}`, runId, createdAt, files, conversationDigest: 'd' };
}

describe('rewind restore containment', () => {
  it('restores files inside the project root', async () => {
    await restoreRewindFiles(root, snapshot('run-ok', { 'src/a.ts': 'export {};\n' }));
    expect(await readFile(path.join(root, 'src', 'a.ts'), 'utf8')).toBe('export {};\n');
  });

  it('refuses an entry that climbs out of the root, and writes nothing (audit rewind containment)', async () => {
    await expect(
      restoreRewindFiles(root, snapshot('run-escape', { 'ok.ts': 'x', '../escaped.txt': 'pwned' })),
    ).rejects.toThrow(/escapes the project root/);
    expect(await readdir(base)).toEqual(['project']);
    expect(await readdir(root)).toEqual([]);
  });

  it('refuses an absolute path outside the root', async () => {
    const outside = path.join(base, 'outside.txt');
    await expect(restoreRewindFiles(root, snapshot('run-abs', { [outside]: 'pwned' }))).rejects.toThrow(/escapes the project root/);
    await expect(readFile(outside, 'utf8')).rejects.toThrow();
  });

  it('refuses a write through a symlink that points outside the root', async () => {
    const outsideDir = path.join(base, 'outside-dir');
    await mkdir(outsideDir, { recursive: true });
    await symlink(outsideDir, path.join(root, 'link'));
    await expect(restoreRewindFiles(root, snapshot('run-link', { 'link/x.txt': 'pwned' }))).rejects.toThrow(/symlink/);
    expect(await readdir(outsideDir)).toEqual([]);
  });
});

describe('rewind retention', () => {
  it('keeps only the newest snapshots for each run', async () => {
    for (let index = 1; index <= 25; index += 1) {
      recordRewindSnapshot(snapshot('run-many', { 'a.ts': `${index}` }, index));
    }
    const kept = listRewinds('run-many');
    expect(kept.length).toBe(20);
    expect(kept.at(-1)?.createdAt).toBe(25);
    expect(kept[0]?.createdAt).toBe(6);
  });
});
