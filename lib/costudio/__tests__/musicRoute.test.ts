import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as root from '@/app/api/costudio/route';
import * as music from '@/app/api/costudio/[id]/music/route';

let dir = '';
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (url: string, body: unknown) => new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'music-route-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function start(idea: string): Promise<{ id: string; music: { asset: string | null; title: string; made?: unknown } }> {
  const res = await root.POST(post('http://localhost/api/costudio', { idea }));
  expect(res.status).toBe(201);
  return ((await res.json()) as { film: { id: string; music: { asset: string | null; title: string; made?: unknown } } }).film;
}

describe('a new film and its music', () => {
  it('starts with a composed bed, unless the words say no music', async () => {
    const yes = await start('A walk along the river at dawn.');
    expect(yes.music.asset).toMatch(/^[a-f0-9]{64}$/);
    expect(yes.music.title).toMatch(/ bed$/);
    const no = await start('A walk along the river at dawn, with no music.');
    expect(no.music.asset).toBeNull();
  });
});

describe('POST /api/costudio/[id]/music', () => {
  it('composes the chosen mood, then turns the music off', async () => {
    const film = await start('A bakery on Main Street.');
    const url = `http://localhost/api/costudio/${film.id}/music`;
    const composed = await music.POST(post(url, { mood: 'calm' }), params(film.id));
    expect(composed.status).toBe(200);
    const body = (await composed.json()) as { project: { music: { asset: string; title: string; made: { mood: string } } } };
    expect(body.project.music.title).toBe('Calm bed');
    expect(body.project.music.made.mood).toBe('calm');
    const off = await music.POST(post(url, { off: true }), params(film.id));
    expect(off.status).toBe(200);
    expect(((await off.json()) as { project: { music: { asset: unknown } } }).project.music.asset).toBeNull();
  });

  it('makes another version with no body', async () => {
    const film = await start('A bakery on Main Street.');
    const url = `http://localhost/api/costudio/${film.id}/music`;
    const first = (await (await music.POST(post(url, { mood: 'tender', seed: 3 }), params(film.id))).json()) as { project: { music: { asset: string } } };
    const second = (await (await music.POST(post(url, {}), params(film.id))).json()) as { project: { music: { asset: string; made: { mood: string } } } };
    expect(second.project.music.made.mood).toBe('tender');
    expect(second.project.music.asset).not.toBe(first.project.music.asset);
  });

  it('refuses a mood it does not know, and a film that is not there', async () => {
    const film = await start('A bakery on Main Street.');
    const bad = await music.POST(post(`http://localhost/api/costudio/${film.id}/music`, { mood: 'jazzy' }), params(film.id));
    expect(bad.status).toBe(400);
    const gone = await music.POST(post('http://localhost/api/costudio/0000000000000000/music', {}), params('0000000000000000'));
    expect(gone.status).toBe(404);
  });
});
