import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CodeSpaceStoreError,
  JsonCodeSpaceStore,
  SCHEMA_VERSION,
  databasePathFor,
  toStoreError,
  type CodeSpaceServerData,
} from '../serverStore';

type Todo = CodeSpaceServerData['todos'][number];

let dir = '';

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'store-sqlite-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function todo(id: string, content = 'x'): Todo {
  return { id, sessionId: 's', content, status: 'pending', createdAt: 1, updatedAt: 1 } as unknown as Todo;
}

/** The store's own connection, to read SQLite's change counter. Tests only. */
function connectionOf(store: JsonCodeSpaceStore): DatabaseSync {
  return (store as unknown as { db: DatabaseSync }).db;
}

describe('SQLite run store', () => {
  it('stores records in a WAL database and reads them back in order', async () => {
    const store = new JsonCodeSpaceStore(path.join(dir, 'server-store.json'));
    await store.upsert('todos', todo('a'));
    await store.upsert('todos', todo('b'));
    expect((await store.read()).todos.map((item) => item.id)).toEqual(['a', 'b']);
    const mode = connectionOf(store).prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    expect(mode.journal_mode).toBe('wal');
    const busy = connectionOf(store).prepare('PRAGMA busy_timeout').get() as { timeout: number };
    expect(busy.timeout).toBeGreaterThan(0);
    expect(store.databasePath).toBe(path.join(dir, 'server-store.sqlite'));
    store.close();
  });

  it('writes only the rows that changed', async () => {
    const store = new JsonCodeSpaceStore(path.join(dir, 'server-store.json'));
    await store.update((data) => {
      for (let index = 0; index < 50; index += 1) data.todos.push(todo(`t${index}`));
    });
    const conn = connectionOf(store);
    const before = (conn.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    await store.update((data) => {
      data.todos[10]!.updatedAt = 2;
    });
    const after = (conn.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    // One row changed; the caller's update touched nothing else.
    expect(after - before).toBe(1);
    expect((await store.read()).todos[10]!.updatedAt).toBe(2);
    store.close();
  });

  it('removes a record the mutator dropped and keeps the newest KEPT per kind', async () => {
    const store = new JsonCodeSpaceStore(path.join(dir, 'server-store.json'), 2);
    for (const id of ['a', 'b', 'c']) await store.upsert('todos', todo(id));
    expect((await store.read()).todos.map((item) => item.id)).toEqual(['b', 'c']);
    await store.update((data) => {
      data.todos.splice(0, data.todos.length);
    });
    expect((await store.read()).todos).toEqual([]);
    store.close();
  });

  it('keeps 1,000 records of each kind by default', async () => {
    const store = new JsonCodeSpaceStore(path.join(dir, 'server-store.json'));
    await store.update((data) => {
      for (let index = 0; index < 1_003; index += 1) data.todos.push(todo(`t${index}`));
    });
    const todos = (await store.read()).todos;
    expect(todos).toHaveLength(1_000);
    expect(todos[0]!.id).toBe('t3');
    store.close();
  });

  it('a failed mutator rolls back its own transaction and the next update still runs', async () => {
    const store = new JsonCodeSpaceStore(path.join(dir, 'server-store.json'));
    await store.upsert('todos', todo('kept'));
    await expect(
      store.update((data) => {
        data.todos.push(todo('never-saved'));
        throw new Error('mutator failed');
      }),
    ).rejects.toThrow('mutator failed');
    await store.upsert('todos', todo('after'));
    expect((await store.read()).todos.map((item) => item.id)).toEqual(['kept', 'after']);
    store.close();
  });

  it('two store instances on one file both keep their writes', async () => {
    const file = path.join(dir, 'server-store.json');
    const first = new JsonCodeSpaceStore(file);
    const second = new JsonCodeSpaceStore(file);
    await Promise.all([first.upsert('todos', todo('from-first')), second.upsert('todos', todo('from-second'))]);
    expect((await first.read()).todos.map((item) => item.id).sort()).toEqual(['from-first', 'from-second']);
    first.close();
    second.close();
  });

  it('keeps records that share an id, or have none, as the JSON file did', async () => {
    const file = path.join(dir, 'server-store.json');
    const store = new JsonCodeSpaceStore(file);
    await store.update((data) => {
      data.todos.push(todo('same'), todo('same'), { content: 'no id' } as unknown as Todo);
    });
    expect((await store.read()).todos).toHaveLength(3);
    await store.update((data) => {
      data.todos.splice(0, 1);
    });
    const left = (await store.read()).todos;
    expect(left.map((item) => (item as { id?: string }).id)).toEqual(['same', undefined]);
    store.close();
  });

  it('copies the old JSON file in once, then keeps that file renamed', async () => {
    const file = path.join(dir, 'server-store.json');
    const legacy = { todos: [todo('old-1'), todo('old-2')] };
    await writeFile(file, JSON.stringify(legacy), 'utf8');
    const store = new JsonCodeSpaceStore(file);
    expect((await store.read()).todos.map((item) => item.id)).toEqual(['old-1', 'old-2']);
    const status = store.status();
    expect(status.backend).toBe('sqlite');
    expect(status.notice).toMatch(/Copied 2 run records/);
    const names = await readdir(dir);
    expect(names.some((name) => /^server-store\.json\.migrated-\d+$/.test(name))).toBe(true);
    expect(names).not.toContain('server-store.json');
    store.close();

    // A second start does not copy again, even though the database already exists.
    const again = new JsonCodeSpaceStore(file);
    await again.upsert('todos', todo('new'));
    expect((await again.read()).todos.map((item) => item.id)).toEqual(['old-1', 'old-2', 'new']);
    expect(again.status().notice).toBeNull();
    again.close();
  });

  it('renames an old JSON file even when it held no records', async () => {
    const file = path.join(dir, 'server-store.json');
    await writeFile(file, JSON.stringify({ todos: [] }), 'utf8');
    const store = new JsonCodeSpaceStore(file);
    expect((await store.read()).todos).toEqual([]);
    expect((await readdir(dir)).some((name) => name.startsWith('server-store.json.migrated-'))).toBe(true);
    store.close();
  });

  it('a failed copy leaves the old file in use and says so', async () => {
    const file = path.join(dir, 'server-store.json');
    // A damaged old file with no good previous copy cannot be copied, so the database stays empty and the file stays in use.
    await writeFile(file, '{"todos": [{"id": "tor', 'utf8');
    const store = new JsonCodeSpaceStore(file);
    const status = store.status();
    expect(status.backend).toBe('legacy-json');
    expect(status.notice).toMatch(/still in use/);
    const names = await readdir(dir);
    expect(names).toContain('server-store.json');
    expect(names.some((name) => name.includes('.migrated-'))).toBe(false);
    expect(await readFile(file, 'utf8')).toBe('{"todos": [{"id": "tor');
  });

  it('sets a damaged database aside under a new name and starts a new one', async () => {
    const file = path.join(dir, 'server-store.json');
    const dbPath = databasePathFor(file);
    const garbage = 'this is not a SQLite database. '.repeat(40);
    await writeFile(dbPath, garbage, 'utf8');
    const store = new JsonCodeSpaceStore(file);
    await store.upsert('todos', todo('fresh'));
    expect((await store.read()).todos.map((item) => item.id)).toEqual(['fresh']);
    const names = await readdir(dir);
    const aside = names.find((name) => name.startsWith('server-store.sqlite.corrupt-'));
    expect(aside).toBeDefined();
    expect(await readFile(path.join(dir, aside!), 'utf8')).toBe(garbage);
    expect(store.status().notice).toMatch(/kept as/);
    store.close();
  });

  it('refuses a database written by a newer schema instead of opening it', async () => {
    const file = path.join(dir, 'server-store.json');
    const dbPath = databasePathFor(file);
    const db = new DatabaseSync(dbPath);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    const store = new JsonCodeSpaceStore(file);
    await expect(store.read()).rejects.toMatchObject({ code: 'newer_schema' });
  });
});

describe('store error classification', () => {
  it('maps a full disk to disk_full', () => {
    expect(toStoreError({ errcode: 13, message: 'database or disk is full' }, '/x/store.sqlite')).toBeInstanceOf(CodeSpaceStoreError);
    expect(toStoreError({ code: 'ENOSPC' }, '/x/store.sqlite')).toMatchObject({ code: 'disk_full' });
  });

  it('maps a permission failure to no_permission', () => {
    expect(toStoreError({ code: 'EACCES' }, '/x/store.sqlite')).toMatchObject({ code: 'no_permission' });
    expect(toStoreError({ errcode: 8, message: 'attempt to write a readonly database' }, '/x/store.sqlite')).toMatchObject({ code: 'no_permission' });
  });

  it('maps a damaged file to corrupt', () => {
    expect(toStoreError({ errcode: 26, message: 'file is not a database' }, '/x/store.sqlite')).toMatchObject({ code: 'corrupt' });
    expect(toStoreError({ errcode: 11, message: 'database disk image is malformed' }, '/x/store.sqlite')).toMatchObject({ code: 'corrupt' });
  });

  it('returns any other error unchanged, so a mutator error is not called a store failure', () => {
    const mutatorError = new Error('mutator failed');
    expect(toStoreError(mutatorError, '/x/store.sqlite')).toBe(mutatorError);
  });

  it('gives each typed error a message that says what to do', () => {
    const full = toStoreError({ code: 'ENOSPC' }, '/x/store.sqlite') as CodeSpaceStoreError;
    expect(full.message).toMatch(/Free some disk space/);
  });
});
