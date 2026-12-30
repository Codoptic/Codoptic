// @vitest-environment node
/** Listing Tic's folder shows the names in it: private only when a name is the person's own, not one Tic wrote in a clean conversation. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { workTools } from '../tools/work';
import { useStateDir } from './adversary-harness';

useStateDir();

const TIC = 'tic_filelist_test';
const tool = (name: string) => workTools().find((item) => item.spec.name === name)!;

describe('listing the Tic folder', () => {
  let folder = '';
  let previous: string | undefined;
  beforeEach(async () => {
    previous = process.env.CODOPTIC_TIC_FILES;
    folder = await mkdtemp(path.join(os.tmpdir(), 'tic-list-'));
    process.env.CODOPTIC_TIC_FILES = folder;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.CODOPTIC_TIC_FILES;
    else process.env.CODOPTIC_TIC_FILES = previous;
  });

  it('shows only files Tic wrote in a clean conversation: the listing is not private', async () => {
    await tool('file_write').run({ path: 'herbs.md', content: 'Ferns' }, { ticId: TIC, via: 'mac', private: false } as never);
    const listed = await tool('file_list').run({}, { ticId: TIC, via: 'mac', private: false } as never);
    expect(listed.text).toContain('herbs.md');
    expect(listed.private).toBe(false);
  });

  it('a listing that shows a file the person made is private', async () => {
    await tool('file_write').run({ path: 'herbs.md', content: 'Ferns' }, { ticId: TIC, via: 'mac', private: false } as never);
    await writeFile(path.join(folder, 'owner.md'), 'Their own words.');
    const listed = await tool('file_list').run({}, { ticId: TIC, via: 'mac', private: false } as never);
    expect(listed.private).toBe(true);
  });

  it('a folder that holds only files Tic wrote in a clean conversation is not private', async () => {
    // The trial's ledgers folder: twelve files Tic wrote, listed from the Tic folder.
    await tool('file_write').run({ path: 'ledgers/ledger-01.txt', content: 'Total: $12.00' }, { ticId: TIC, via: 'mac', private: false } as never);
    await tool('file_write').run({ path: 'ledgers/ledger-02.txt', content: 'Total: $14.00' }, { ticId: TIC, via: 'mac', private: false } as never);
    const listed = await tool('file_list').run({}, { ticId: TIC, via: 'mac', private: false } as never);
    expect(listed.text).toContain('ledgers/');
    expect(listed.private).toBe(false);
  });

  it('a folder that holds a file the person made is private', async () => {
    await mkdir(path.join(folder, 'Invoices'), { recursive: true });
    await writeFile(path.join(folder, 'Invoices', 'owner-invoice.txt'), 'Their own words.');
    const listed = await tool('file_list').run({}, { ticId: TIC, via: 'mac', private: false } as never);
    expect(listed.private).toBe(true);
  });
});
