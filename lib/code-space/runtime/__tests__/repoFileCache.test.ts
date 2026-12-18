import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateRepositoryFileCache, listRepositoryFiles } from '../repoMap';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-repo-cache-'));
  await writeFile(path.join(root, 'a.ts'), 'a');
  invalidateRepositoryFileCache();
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

describe('listRepositoryFiles cache', () => {
  it('shares one walk between back-to-back calls, so a new file is not seen until invalidated', async () => {
    expect(await listRepositoryFiles(root)).toEqual(['a.ts']);
    await writeFile(path.join(root, 'b.ts'), 'b');
    expect(await listRepositoryFiles(root)).toEqual(['a.ts']);
    invalidateRepositoryFileCache(root);
    expect((await listRepositoryFiles(root)).sort()).toEqual(['a.ts', 'b.ts']);
  });

  it('expires on its own after a couple of seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await listRepositoryFiles(root);
    await writeFile(path.join(root, 'c.ts'), 'c');
    vi.setSystemTime(Date.now() + 2_500);
    expect((await listRepositoryFiles(root)).sort()).toEqual(['a.ts', 'c.ts']);
  });

  it('hands each caller its own array so one cannot corrupt another', async () => {
    const first = await listRepositoryFiles(root);
    first.push('junk');
    expect(await listRepositoryFiles(root)).toEqual(['a.ts']);
  });
});
