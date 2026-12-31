// @vitest-environment node
/**
 * A file Tic wrote keeps the mark of the conversation it was written in, so reading it back does not make a clean
 * conversation private. A file the person changed, or one Tic did not write, is the person's own: private when read.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { workTools } from '../tools/work';
import { useStateDir } from './adversary-harness';

useStateDir();

const TIC = 'tic_madefiles_test';
const tool = (name: string) => workTools().find((item) => item.spec.name === name)!;

describe('a file Tic wrote keeps the mark of the conversation it was written in', () => {
  let folder = '';
  let previous: string | undefined;
  beforeEach(async () => {
    previous = process.env.CODOPTIC_TIC_FILES;
    folder = await mkdtemp(path.join(os.tmpdir(), 'tic-made-'));
    process.env.CODOPTIC_TIC_FILES = folder;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.CODOPTIC_TIC_FILES;
    else process.env.CODOPTIC_TIC_FILES = previous;
  });

  it('written in a conversation that was not private, it reads back without making that conversation private', async () => {
    const written = await tool('file_write').run({ path: 'plants.md', content: 'Ferns\nHostas\n' }, { ticId: TIC, via: 'mac', private: false } as never);
    expect(written.failed).toBeFalsy();
    const read = await tool('file_read').run({ path: 'plants.md' }, { ticId: TIC, via: 'mac', private: false } as never);
    expect(read.failed).toBeFalsy();
    expect(read.text).toContain('Ferns');
    expect(read.private).toBe(false);
  });

  it('written in a private conversation, it stays private when read back', async () => {
    await tool('file_write').run({ path: 'notes.md', content: 'Private words.' }, { ticId: TIC, via: 'mac', private: true } as never);
    const read = await tool('file_read').run({ path: 'notes.md' }, { ticId: TIC, via: 'mac', private: false } as never);
    expect(read.private).toBe(true);
  });

  it('a file the person made, which Tic did not write, is private when read', async () => {
    await writeFile(path.join(folder, 'owner.md'), 'Their own words.');
    const read = await tool('file_read').run({ path: 'owner.md' }, { ticId: TIC, via: 'mac', private: false } as never);
    expect(read.private).toBe(true);
  });

  it('a file Tic wrote and the person changed later is the person’s own again, and is private when read', async () => {
    await tool('file_write').run({ path: 'plants.md', content: 'Ferns\n' }, { ticId: TIC, via: 'mac', private: false } as never);
    await writeFile(path.join(folder, 'plants.md'), 'Changed by the person.');
    const read = await tool('file_read').run({ path: 'plants.md' }, { ticId: TIC, via: 'mac', private: false } as never);
    expect(read.private).toBe(true);
  });
});
