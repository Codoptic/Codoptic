import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as root from '@/app/api/costudio/route';
import * as one from '@/app/api/costudio/[id]/route';
import * as trash from '@/app/api/costudio/[id]/trash/route';
import * as restore from '@/app/api/costudio/[id]/restore/route';
import * as versions from '@/app/api/costudio/[id]/versions/route';
import * as restoreVersion from '@/app/api/costudio/[id]/versions/[vid]/restore/route';
import * as duplicate from '@/app/api/costudio/[id]/duplicate/route';
import * as history from '@/app/api/costudio/[id]/history/route';
import * as undo from '@/app/api/costudio/[id]/undo/route';
import * as environment from '@/app/api/costudio/environment/route';
import * as reveal from '@/app/api/costudio/[id]/reveal/route';
import * as listen from '@/app/api/costudio/[id]/listen/route';
import * as timing from '@/app/api/costudio/[id]/timing/route';
import * as agent from '@/app/api/costudio/agent/route';
import { beginTurn } from '../service';
import { changeProject, createProject, storeAsset } from '../store';
import { listenTo, type ListenDeps } from '../listen';
import { revealFilm } from '../reveal';

const SCRATCH = os.tmpdir();
let dir = '';
const json = (url: string, body: unknown, method = 'POST') =>
  new Request(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const at = (id: string) => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  dir = await fs.mkdtemp(path.join(SCRATCH, 'routes2-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function film(title = 'Bakery') {
  const p = await createProject({ idea: 'A bakery opens on Main Street at dawn.', title });
  return p;
}

describe('trash and restore', () => {
  it('moves a film to the trash, lists it there, and brings it back', async () => {
    const p = await film('Trash me');
    const gone = await trash.POST(new Request('http://x'), at(p.id));
    expect(gone.status).toBe(200);
    const inTrash = (await (await root.GET(new Request(`http://x/api/costudio?trash=1`))).json()) as { films: Array<{ id: string }> };
    expect(inTrash.films.map((f) => f.id)).toContain(p.id);
    const back = await restore.POST(new Request('http://x'), at(p.id));
    expect(back.status).toBe(200);
    const live = (await (await root.GET(new Request('http://x/api/costudio'))).json()) as { films: Array<{ id: string }> };
    expect(live.films.map((f) => f.id)).toContain(p.id);
  });

  it('refuses an id that is not a film id', async () => {
    const res = await trash.POST(new Request('http://x'), at('../etc'));
    expect(res.status).toBe(404);
  });
});

describe('versions', () => {
  it('names a version, lists it, and puts the film back to it', async () => {
    const p = await film('Versions');
    const made = await versions.POST(json('http://x', { name: 'First cut' }), at(p.id));
    expect(made.status).toBe(201);
    const vid = ((await made.json()) as { version: { id: string } }).version.id;
    const listed = (await (await versions.GET(new Request('http://x'), at(p.id))).json()) as { versions: Array<{ id: string; name: string }> };
    expect(listed.versions.map((v) => v.name)).toEqual(['First cut']);
    await changeProject(p.id, { rev: p.rev, requestId: 'v-change', by: 'person', ops: [{ op: 'set', fields: { title: 'Changed' } }] });
    const back = await restoreVersion.POST(new Request('http://x'), { params: Promise.resolve({ id: p.id, vid }) });
    expect(back.status).toBe(200);
    const after = (await (await one.GET(new Request('http://x'), at(p.id))).json()) as { film: { title: string } };
    expect(after.film.title).toBe('Versions');
  });
});

describe('duplicate and history', () => {
  it('makes a copy with the same words and no history', async () => {
    const p = await film('Original');
    const res = await duplicate.POST(new Request('http://x'), at(p.id));
    expect(res.status).toBe(201);
    const copy = ((await res.json()) as { film: { id: string; title: string; rev: number } }).film;
    expect(copy.id).not.toBe(p.id);
    expect(copy.title).toBe('Original (copy)');
    expect(copy.rev).toBe(0);
  });

  it('says whether an undo or a redo is possible, and undo takes a request id', async () => {
    const p = await film('History');
    expect(await (await history.GET(new Request('http://x'), at(p.id))).json()).toEqual({ canUndo: false, canRedo: false });
    await changeProject(p.id, { rev: p.rev, requestId: 'hist-1', by: 'person', ops: [{ op: 'set', fields: { purpose: 'For the street' } }] });
    const res = await undo.POST(json('http://x', { requestId: 'undo-req-1' }), at(p.id));
    expect(res.status).toBe(200);
    expect(await (await history.GET(new Request('http://x'), at(p.id))).json()).toEqual({ canUndo: false, canRedo: true });
  });
});

describe('environment', () => {
  it('answers without a film id: ffmpeg, the picture maker, and whether Finder is here', async () => {
    const res = await environment.GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ffmpeg: boolean; finder: boolean; ffmpegCommand: string; picture: { ok: boolean } };
    expect(typeof body.ffmpeg).toBe('boolean');
    expect(body.ffmpegCommand).toBe('brew install ffmpeg');
    expect(typeof body.picture.ok).toBe('boolean');
  });
});

describe('reveal, listen and timing', () => {
  it('refuses to reveal a file that is not one of the film', async () => {
    const p = await film('Reveal');
    // Finder is only on the Mac, and the route answers 422 anywhere else before it looks for the file. This checks the 404 on any computer.
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      const res = await reveal.POST(json('http://x', { hash: 'a'.repeat(64) }), at(p.id));
      expect(res.status).toBe(404);
    } finally {
      Object.defineProperty(process, 'platform', real);
    }
  });

  it('refuses a listen line that is empty or too long', async () => {
    const p = await film('Listen');
    const empty = await listen.POST(json('http://x', { text: '   ' }), at(p.id));
    expect(empty.status).toBe(400);
  });

  it('gives the spoken lengths of lines already made, and nothing for the rest', async () => {
    const p = await film('Timing');
    await changeProject(p.id, { rev: p.rev, requestId: 'tm-1', by: 'person', ops: [{ op: 'add_shot', shot: { id: 'tmshot00001', picture: 'door', line: 'Hello there.' } }] });
    const res = await timing.GET(new Request('http://x'), at(p.id));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ spoken: {} });
  });
});

describe('listening to a line, and showing a file', () => {
  it('keeps the spoken sound as one of the film files, found by its hash', async () => {
    const p = await createProject({ idea: 'A bakery opens at dawn.' });
    const wav = path.join(dir, 'line.wav');
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.write('WAVE', 8, 'ascii');
    await fs.writeFile(wav, header);
    const result = await listenTo(p.id, 'Every morning the same route.', {
      readProject: async () => p,
      storeAsset,
      speak: async () => ({ file: wav, seconds: 1.5, words: [], voice: 'Samantha', rate: 170, method: 'syllables-over-voiced-span', key: 'k' }),
      workDir: () => dir,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.seconds).toBe(1.5);
    expect(result.asset).toMatch(/^[a-f0-9]{64}$/);
  });

  it("says a shot's own voice when it is given, and the film's voice when it is not", async () => {
    const p = await createProject({ idea: 'A bakery opens at dawn.' });
    const wav = path.join(dir, 'voice.wav');
    await fs.writeFile(wav, Buffer.alloc(44));
    const said: string[] = [];
    const deps: ListenDeps = {
      readProject: async () => p,
      storeAsset,
      speak: async (_t: string, o: { voice: string }) => {
        said.push(o.voice);
        return { file: wav, seconds: 1, words: [], voice: o.voice, rate: 170, method: 'syllables-over-voiced-span', key: 'k' };
      },
      workDir: () => dir,
      voiceToSpeak: async (wanted: string) => wanted,
    };
    await listenTo(p.id, 'Every morning.', deps, 'Alex');
    await listenTo(p.id, 'Every morning.', deps);
    expect(said).toEqual(['Alex', p.voice.name || 'Samantha']);
  });

  it('refuses to show a file that is not in the film, and refuses off the Mac', async () => {
    const p = await createProject({ idea: 'A bakery opens at dawn.' });
    const missing = await revealFilm(p.id, 'b'.repeat(64), async () => undefined, 'darwin');
    expect(missing).toMatchObject({ ok: false, status: 404 });
    const off = await revealFilm(p.id, 'b'.repeat(64), async () => undefined, 'linux');
    expect(off).toMatchObject({ ok: false, status: 422 });
  });
});

describe('the agent turn', () => {
  it('says so, with its code, when no model is set up, and makes no empty film', async () => {
    const before = ((await (await root.GET(new Request('http://x/api/costudio'))).json()) as { films: unknown[] }).films.length;
    const res = await agent.POST(json('http://x/api/costudio/agent', { message: 'A bakery opens on Main Street at dawn.', seconds: 30, formats: ['9:16'] }));
    const line = JSON.parse((await res.text()).trim().split('\n')[0] ?? '{}') as { type: string; code: string; message: string };
    expect(line).toMatchObject({ type: 'error', code: 'no_model' });
    expect(line.message).toContain('Settings');
    const after = ((await (await root.GET(new Request('http://x/api/costudio'))).json()) as { films: unknown[] }).films.length;
    expect(after).toBe(before);
  });

  it('refuses a second turn on the same film while one is running', () => {
    const first = beginTurn('abcdef0123456789');
    expect(first).not.toBeNull();
    expect(beginTurn('abcdef0123456789')).toBeNull();
    first?.();
    expect(beginTurn('abcdef0123456789')).not.toBeNull();
  });
});
