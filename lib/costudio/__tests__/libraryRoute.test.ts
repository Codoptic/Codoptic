import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as library from '@/app/api/costudio/library/route';

/** The library route: list, save and remove, with the size and count limits and a picture that is not a picture. */

const SCRATCH = path.join(os.tmpdir(), 'costudio-tests');
let dir = '';
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
const post = (body: unknown) => new Request('http://localhost/api/costudio/library', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const del = (id: string) => new Request(`http://localhost/api/costudio/library?id=${id}`, { method: 'DELETE' });

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  dir = await fs.mkdtemp(path.join(SCRATCH, 'library-route-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('the library route', () => {
  it('starts empty, saves a place with a picture, and lists it', async () => {
    const empty = (await (await library.GET()).json()) as { entries: unknown[]; limit: number };
    expect(empty.entries).toEqual([]);
    expect(empty.limit).toBe(200);
    const res = await library.POST(post({ kind: 'place', name: 'The bakery', look: 'warm street front', picture: png.toString('base64') }));
    expect(res.status).toBe(201);
    const list = (await (await library.GET()).json()) as { entries: Array<{ name: string }> };
    expect(list.entries.map((e) => e.name)).toEqual(['The bakery']);
  });

  it('refuses a picture that is not a picture, with the words to fix it', async () => {
    const res = await library.POST(post({ kind: 'place', name: 'Not a photo', look: '', picture: Buffer.from('just some text, not an image').toString('base64') }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/not a picture/);
  });

  it('refuses a picture over the size limit with 413', async () => {
    const big = Buffer.alloc(8 * 1024 * 1024 + 1, 1);
    big.set(png.subarray(0, 8));
    const res = await library.POST(post({ kind: 'place', name: 'Too big', look: '', picture: big.toString('base64') }));
    expect(res.status).toBe(413);
  });

  it('refuses a name over its limit and an unknown kind with 422 and 400', async () => {
    const long = await library.POST(post({ kind: 'place', name: 'x'.repeat(61), look: '' }));
    expect([400, 422]).toContain(long.status);
    const kind = await library.POST(post({ kind: 'robot', name: 'Nope', look: '' }));
    expect(kind.status).toBe(400);
  });

  it('refuses a realistic picture of a named real person with the words the shots use', async () => {
    const res = await library.POST(post({ kind: 'person', name: 'Jane Smith', look: 'a realistic photo of Jane Smith', picture: png.toString('base64') }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/named real person/);
  });

  it('keeps at most 200 entries and says so at the 201st with 409', async () => {
    const list = (await (await library.GET()).json()) as { entries: unknown[] };
    const have = list.entries.length;
    for (let i = have; i < 200; i++) {
      const r = await library.POST(post({ kind: 'look', name: `Look ${i}`, look: 'soft light' }));
      expect(r.status).toBe(201);
    }
    const full = await library.POST(post({ kind: 'look', name: 'One too many', look: 'soft light' }));
    expect(full.status).toBe(409);
    const again = (await (await library.GET()).json()) as { entries: unknown[] };
    expect(again.entries.length).toBe(200);
  });

  it('removes an entry by id, and refuses an id that is not letters, digits, - or _', async () => {
    const list = (await (await library.GET()).json()) as { entries: Array<{ id: string }> };
    const first = list.entries[0]!;
    const removed = await library.DELETE(del(first.id));
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ ok: true, removed: true });
    const bad = await library.DELETE(del('../secret'));
    expect(bad.status).toBe(400);
    // An id in the library's form that is not there: nothing removed, and not an error.
    const absent = await library.DELETE(del('abcdefgh1234'));
    expect(absent.status).toBe(200);
    expect(await absent.json()).toEqual({ ok: true, removed: false });
    // An id that is not an entry's form at all: refused, as not found.
    const unknown = await library.DELETE(del('nothere'));
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ ok: false, error: 'There is no such library entry.' });
  });
});
