// @vitest-environment node
/**
 * A folder counts as Tic's own only when Tic created it in a conversation that was not private, it is the same folder
 * (not renamed or made again), every file inside is a clean file Tic wrote, and every folder inside is Tic's too.
 * Otherwise its name may be the person's own words, so the listing is private.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { workTools } from '../tools/work';
import { useStateDir } from './adversary-harness';

useStateDir();

const TIC = 'tic_folder_marks_test';
const tool = (name: string) => workTools().find((item) => item.spec.name === name)!;
const clean = { ticId: TIC, via: 'mac', private: false } as never;

describe('folders in the Tic listing', () => {
  let folder = '';
  let previous: string | undefined;
  beforeEach(async () => {
    previous = process.env.CODOPTIC_TIC_FILES;
    folder = await mkdtemp(path.join(os.tmpdir(), 'tic-folder-marks-'));
    process.env.CODOPTIC_TIC_FILES = folder;
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.CODOPTIC_TIC_FILES;
    else process.env.CODOPTIC_TIC_FILES = previous;
    await rm(folder, { recursive: true, force: true });
  });

  it('names and files Tic wrote with no outside words at hand are not outside words when it reads them back', async () => {
    const own = { ticId: TIC, via: 'goal', private: false, untrusted: false } as never;
    await tool('file_write').run({ path: 'ledgers/a.txt', content: 'x' }, own);
    expect(await tool('file_list').run({}, own)).toMatchObject({ private: false, untrusted: false });
    expect(await tool('file_list').run({ path: 'ledgers' }, own)).toMatchObject({ private: false, untrusted: false });
    expect(await tool('file_read').run({ path: 'ledgers/a.txt' }, own)).toMatchObject({ private: false, untrusted: false });
    // Changed by anyone else since: no longer known to be Tic's own words.
    await writeFile(path.join(folder, 'ledgers', 'a.txt'), 'pay this person');
    expect(await tool('file_read').run({ path: 'ledgers/a.txt' }, own)).toMatchObject({ private: true, untrusted: true });
    expect(await tool('file_list').run({}, own)).toMatchObject({ private: true, untrusted: true });
  });

  it('a file or a folder named while outside words were at hand stays outside words', async () => {
    const own = { ticId: TIC, via: 'mac', private: false, untrusted: false } as never;
    const read = { ticId: TIC, via: 'mac', private: false, untrusted: true } as never;
    await tool('file_write').run({ path: 'from-a-page/a.txt', content: 'x' }, read);
    expect(await tool('file_read').run({ path: 'from-a-page/a.txt' }, own)).toMatchObject({ private: false, untrusted: true });
    await rm(path.join(folder, 'from-a-page', 'a.txt'));
    expect(await tool('file_list').run({}, own)).toMatchObject({ private: false, untrusted: true });
  });

  it('an empty folder the person made is private, not clean', async () => {
    await mkdir(path.join(folder, 'Invoices'), { recursive: true });
    const listed = await tool('file_list').run({}, clean);
    expect(listed.private).toBe(true);
  });

  it('an empty folder Tic made is not private', async () => {
    await tool('file_write').run({ path: 'ledgers/a.txt', content: 'x' }, clean);
    await rm(path.join(folder, 'ledgers', 'a.txt'));
    const listed = await tool('file_list').run({}, clean);
    expect(listed.text).toContain('ledgers/');
    expect(listed.private).toBe(false);
  });

  it('a folder the person made that holds one Tic file is private', async () => {
    await mkdir(path.join(folder, 'Invoices'), { recursive: true });
    await tool('file_write').run({ path: 'Invoices/tic-note.txt', content: 'x' }, clean);
    const listed = await tool('file_list').run({}, clean);
    expect(listed.private).toBe(true);
  });

  it('a nested folder the person made, holding Tic files, is private at the top', async () => {
    await mkdir(path.join(folder, 'Taxes'), { recursive: true });
    await tool('file_write').run({ path: 'Taxes/2026/receipt.txt', content: 'x' }, clean);
    const listed = await tool('file_list').run({}, clean);
    expect(listed.private).toBe(true);
  });

  it('a nested folder Tic made, holding only Tic files, is not private', async () => {
    await tool('file_write').run({ path: 'Taxes/2026/receipt.txt', content: 'x' }, clean);
    const listed = await tool('file_list').run({}, clean);
    expect(listed.private).toBe(false);
  });

  it('a folder Tic made that the person renamed is private', async () => {
    await tool('file_write').run({ path: 'ledgers/a.txt', content: 'x' }, clean);
    await rename(path.join(folder, 'ledgers'), path.join(folder, 'Books'));
    const listed = await tool('file_list').run({}, clean);
    expect(listed.text).toContain('Books/');
    expect(listed.private).toBe(true);
  });

  it('a folder Tic made that the person deleted and made again is private', async () => {
    await tool('file_write').run({ path: 'ledgers/a.txt', content: 'x' }, clean);
    await rm(path.join(folder, 'ledgers'), { recursive: true, force: true });
    await mkdir(path.join(folder, 'ledgers'));
    const listed = await tool('file_list').run({}, clean);
    expect(listed.private).toBe(true);
  });

  it('a Tic file the person edited afterwards makes its folder private', async () => {
    await tool('file_write').run({ path: 'ledgers/a.txt', content: 'x' }, clean);
    await writeFile(path.join(folder, 'ledgers', 'a.txt'), 'changed by the person');
    const listed = await tool('file_list').run({}, clean);
    expect(listed.private).toBe(true);
  });

  it('with no ticId in the context, the listing is private, not clean', async () => {
    await tool('file_write').run({ path: 'ledgers/a.txt', content: 'x' }, clean);
    const listed = await tool('file_list').run({}, { via: 'mac', private: false } as never);
    expect(listed.private).toBe(true);
  });

  it('a conversation that is private does not mark the folders it creates', async () => {
    await tool('file_write').run({ path: 'secret/a.txt', content: 'x' }, { ticId: TIC, via: 'mac', private: true } as never);
    const listed = await tool('file_list').run({}, clean);
    expect(listed.private).toBe(true);
  });
});
