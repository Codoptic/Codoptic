import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { operationIn } from '../mergeSession';

// A project folder that is not a git repository has no merge open. git fails there, and that must not read as a merge.
describe('an unfinished merge is only reported for a git folder that has one', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'no-git-'));
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('a folder that is not a git repository has no merge or rebase open', () => {
    expect(operationIn(folder)).toBeNull();
  });
});
