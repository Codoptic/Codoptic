import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LegacyJsonCodeSpaceStore } from '../serverStore';

describe('the run store does not grow without end', () => {
  it('keeps the newest records of each kind and, once, a copy of the file from before the first trim', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'store-'));
    const file = path.join(dir, 'server-store.json');
    const store = new LegacyJsonCodeSpaceStore(file, 2);
    const add = (id: string) => store.upsert('todos', { id } as never);
    const ids = async (name: string) => (JSON.parse(await fs.readFile(path.join(dir, name), 'utf8')) as { todos: { id: string }[] }).todos.map((todo) => todo.id);

    await add('a');
    await add('b');
    await expect(fs.access(path.join(dir, 'server-store.backup.json'))).rejects.toThrow();
    await add('c');
    expect(await ids('server-store.json')).toEqual(['b', 'c']);
    expect(await ids('server-store.backup.json')).toEqual(['a', 'b']);
    await add('d');
    expect(await ids('server-store.backup.json')).toEqual(['a', 'b']);
    await fs.rm(dir, { recursive: true, force: true });
  });
});
