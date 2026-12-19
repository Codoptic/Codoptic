import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsonCodeSpaceStore, type CodeSpaceServerData } from '../serverStore';
import { JsonlEventStore } from '../eventStore';

// Long-horizon audit, group B (F3, F4, F5): one failed write must not block the next one; a torn event line
// must not swallow the next event; a corrupt store file must fall back to the last good generation.

type Run = CodeSpaceServerData['runs'][number];

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'store-safety-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function run(id: string): Run {
  return { id, sessionId: 's', projectId: 'p', status: 'queued', mode: 'code', autonomy: 'approval_required', prompt: 'x', createdAt: 1, updatedAt: 1 } as unknown as Run;
}

describe('server store', () => {
  it('a failed mutator rejects its own update and does not block the next one (F3)', async () => {
    const store = new JsonCodeSpaceStore(path.join(dir, 'store.json'));
    await expect(store.update(() => { throw new Error('mutator failed'); })).rejects.toThrow('mutator failed');
    await store.update((data) => { data.runs.push(run('after-failure')); });
    const runs = (await store.read()).runs;
    expect(runs.map((item) => item.id)).toEqual(['after-failure']);
  });

  it('falls back to the last good generation when the store file is corrupt, and keeps the bad bytes (F5)', async () => {
    const file = path.join(dir, 'store.json');
    const store = new JsonCodeSpaceStore(file);
    await store.update((data) => { data.runs.push(run('good-1')); });
    await store.update((data) => { data.runs.push(run('good-2')); });
    await writeFile(file, '{"runs": [{"id": "tor', 'utf8');
    const recovered = await store.read();
    expect(recovered.runs.map((item) => item.id)).toEqual(['good-1']);
    await store.update((data) => { data.runs.push(run('after-recovery')); });
    expect((await store.read()).runs.map((item) => item.id)).toEqual(['good-1', 'after-recovery']);
    const names = await readdir(dir);
    expect(names.some((name) => name.startsWith('store.json.corrupt-'))).toBe(true);
  });

  it('fails loudly when neither generation can be read', async () => {
    const file = path.join(dir, 'store.json');
    await writeFile(file, '{bad', 'utf8');
    const store = new JsonCodeSpaceStore(file);
    await expect(store.read()).rejects.toThrow(/unreadable/);
  });

  it('a fresh store never shares arrays with another store in the same process', async () => {
    const first = new JsonCodeSpaceStore(path.join(dir, 'a.json'));
    await first.update((data) => { data.runs.push(run('only-in-a')); });
    const second = new JsonCodeSpaceStore(path.join(dir, 'b.json'));
    expect((await second.read()).runs).toEqual([]);
  });
});

describe('event store', () => {
  it('an append after a torn line keeps the new event readable (F4)', async () => {
    const root = path.join(dir, 'events');
    const events = new JsonlEventStore(root);
    await events.emit({ type: 'run.created', runId: 'run-torn', payload: { n: 1 } });
    await events.emit({ type: 'run.created', runId: 'run-torn', payload: { n: 2 } });
    const file = path.join(root, `${encodeURIComponent('run-torn')}.jsonl`);
    await writeFile(file, `${await readFile(file, 'utf8')}{"type":"run.created","seq`, 'utf8');
    await events.emit({ type: 'run.created', runId: 'run-torn', payload: { n: 3 } });
    const listed = await events.list('run-torn');
    expect(listed.map((item) => (item.payload as { n: number }).n)).toEqual([1, 2, 3]);
  });
});
