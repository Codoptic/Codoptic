/** Plugin folders are asked for on every model turn. Their files are read again only when they changed, and a change is always seen. */
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { promises as fsPromises } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPluginAt } from '../mcp/plugins';

let dir: string;
const skill = () => path.join(dir, 'skills', 'tidy', 'SKILL.md');
const read = () => readPluginAt(dir, 'user', dir);
/** Long enough for a file to count as settled, without waiting for it. */
const later = () => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'plugin-reread-'));
  await mkdir(path.dirname(skill()), { recursive: true });
  await writeFile(skill(), 'Tidy the desk.');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('reading a plugin folder again', () => {
  it('reads no file when nothing changed, and gives the same digest', async () => {
    later();
    const first = await read();
    const reads = vi.spyOn(fsPromises, 'readFile');
    const second = await read();
    expect(second.digest).toBe(first.digest);
    expect(reads.mock.calls.filter(([file]) => String(file).startsWith(dir))).toEqual([]);
  });

  it('sees a file changed to other words of the same length, even with its old date put back', async () => {
    later();
    const first = await read();
    const before = await stat(skill());
    await writeFile(skill(), 'Wipe the disk.');
    await utimes(skill(), before.atime, before.mtime);
    expect((await stat(skill())).size).toBe(before.size);
    expect(await readFile(skill(), 'utf8')).toBe('Wipe the disk.');
    expect((await read()).digest).not.toBe(first.digest);
  });

  it('sees two writes in the same moment, because a fresh file is always read', async () => {
    const first = await read();
    const reads = vi.spyOn(fsPromises, 'readFile');
    await read();
    expect(reads.mock.calls.some(([file]) => file === skill())).toBe(true);
    await writeFile(skill(), 'Wipe the disk.');
    expect((await read()).digest).not.toBe(first.digest);
  });

  it('sees a file added and a file removed', async () => {
    later();
    const first = await read();
    await mkdir(path.join(dir, 'commands'));
    await writeFile(path.join(dir, 'commands', 'go.md'), 'Go');
    const added = await read();
    expect(added.commands).toEqual(['go']);
    expect(added.digest).not.toBe(first.digest);
    await rm(path.join(dir, 'commands'), { recursive: true });
    expect((await read()).digest).toBe(first.digest);
  });
});
