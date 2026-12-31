import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as root from '@/app/api/costudio/route';
import * as one from '@/app/api/costudio/[id]/route';
import * as assets from '@/app/api/costudio/[id]/assets/route';
import * as asset from '@/app/api/costudio/[id]/assets/[hash]/route';
import * as agent from '@/app/api/costudio/agent/route';
import * as events from '@/app/api/costudio/[id]/events/route';

const SCRATCH = path.join(os.tmpdir(), 'costudio-tests');
let dir = '';
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 200 }, (_, i) => i % 256)]);
const json = (body: unknown) => new Request('http://localhost/api/costudio', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  dir = await fs.mkdtemp(path.join(SCRATCH, 'routes-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function newFilm(): Promise<{ id: string; rev: number }> {
  const res = await root.POST(json({ idea: 'A bakery opens on Main Street at dawn.', title: 'Bakery' }));
  expect(res.status).toBe(201);
  const film = ((await res.json()) as { film: { id: string; rev: number } }).film;
  return film;
}

describe('the Costudio API', () => {
  it('creates a film from a sentence and lists it', async () => {
    const film = await newFilm();
    const list = (await (await root.GET()).json()) as { films: Array<{ id: string }> };
    expect(list.films.map((f) => f.id)).toContain(film.id);
  });

  it('refuses a body with an unknown field, so a typo never changes a film silently', async () => {
    const res = await root.POST(json({ idea: 'x', colour: 'red' }));
    expect(res.status).toBe(400);
  });

  it('applies a change once, and refuses a stale revision with the film as it is', async () => {
    const film = await newFilm();
    const ok = await one.POST(json({ rev: film.rev, requestId: 'r1', ops: [{ op: 'add_shot', shot: { picture: 'the door at dawn' } }] }), params(film.id));
    expect(ok.status).toBe(200);
    const stale = await one.POST(json({ rev: film.rev, requestId: 'r2', ops: [{ op: 'add_shot', shot: { picture: 'again' } }] }), params(film.id));
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as { project: { shots: unknown[] } };
    expect(body.project.shots).toHaveLength(1);
  });

  it('answers 404 for a film that is not there, and for a bad id', async () => {
    expect((await one.GET(new Request('http://localhost/x'), params('aaaaaaaaaaaaaaaa'))).status).toBe(404);
    expect((await one.GET(new Request('http://localhost/x'), params('../etc'))).status).toBe(404);
  });

  it('keeps a picture by its bytes and serves it back, in part when asked for a range', async () => {
    const film = await newFilm();
    const up = await assets.POST(new Request(`http://localhost/api/costudio/${film.id}/assets?kind=picture`, { method: 'POST', body: png }), params(film.id));
    expect(up.status).toBe(201);
    const { asset: saved } = (await up.json()) as { asset: { hash: string; mime: string } };
    expect(saved.mime).toBe('image/png');
    const whole = await asset.GET(new Request('http://localhost/x'), { params: Promise.resolve({ id: film.id, hash: saved.hash }) });
    expect(whole.status).toBe(200);
    expect((await whole.arrayBuffer()).byteLength).toBe(png.byteLength);
    const part = await asset.GET(new Request('http://localhost/x', { headers: { range: 'bytes=0-9' } }), { params: Promise.resolve({ id: film.id, hash: saved.hash }) });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 0-9/${png.byteLength}`);
    expect((await part.arrayBuffer()).byteLength).toBe(10);
  });

  it('refuses an upload that says no kind, or whose bytes are not the kind it says', async () => {
    const film = await newFilm();
    const noKind = await assets.POST(new Request(`http://localhost/x/assets`, { method: 'POST', body: png }), params(film.id));
    expect(noKind.status).toBe(400);
    const wrong = await assets.POST(new Request(`http://localhost/x/assets?kind=sound`, { method: 'POST', body: png }), params(film.id));
    expect(wrong.status).toBe(422);
  });

  it('refuses an agent turn for a film that is not there, and a stream for it', async () => {
    const res = await agent.POST(new Request('http://localhost/api/costudio/agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'hi', projectId: 'aaaaaaaaaaaaaaaa' }) }));
    expect(res.status).toBe(404);
    expect((await events.GET(new Request('http://localhost/x'), params('aaaaaaaaaaaaaaaa'))).status).toBe(404);
  });
});
