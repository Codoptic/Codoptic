import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDefaultBed, bedFileFor, moodFor, needsRecompose, setBed, wantsNoMusic } from '../bed';
import { SAMPLE_RATE, composeScore, wavBytes } from '../score';
import { changeProject, createProject, readProject, storeAsset } from '../store';

let root = '';
beforeAll(async () => {
  await fs.mkdir(os.tmpdir(), { recursive: true });
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bed-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const film = (over: Record<string, string> = {}) => ({ title: 'T', idea: 'a short film', purpose: '', audience: '', look: '', ...over });

describe('moodFor', () => {
  it('picks a mood from the words of the film', () => {
    expect(moodFor(film({ idea: 'a product launch for a new coffee, bright and fun' }))).toBe('bright');
    expect(moodFor(film({ idea: 'a motocross race and a sport drive' }))).toBe('driving');
    expect(moodFor(film({ idea: 'a meditation retreat by the quiet lake' }))).toBe('calm');
    expect(moodFor(film({ idea: 'a family kitchen in the town' }))).toBe('warm');
  });

  it('is never bright or driving for a memorial or tribute', () => {
    expect(moodFor(film({ idea: 'a tribute to our founder, a celebration of her race and speed' }))).toBe('tender');
    expect(moodFor(film({ idea: 'a memorial film with a bright and happy party' }))).toBe('tender');
    expect(moodFor(film({ purpose: 'a farewell to the team', look: 'fast, energetic' }))).toBe('tender');
  });

  it('is warm when the words say nothing in particular', () => {
    expect(moodFor(film({ idea: 'the bridge' }))).toBe('warm');
  });
});

describe('wantsNoMusic', () => {
  it('honours a plain no', () => {
    expect(wantsNoMusic('a short film, no music please')).toBe(true);
    expect(wantsNoMusic('make it silent, just the voice')).toBe(true);
    expect(wantsNoMusic('a warm film about bread')).toBe(false);
  });
});

const withFilm = () => createProject({ idea: 'bread at the corner bakery' });

describe('setBed', () => {
  it('composes a bed in the chosen mood, keeps it as a file of the film, and titles it plainly', async () => {
    const p = await withFilm();
    const r = await setBed(p.id, { mood: 'calm', seed: 5 });
    expect(r.ok).toBe(true);
    const now = (await readProject(p.id))!;
    expect(now.music.asset).toMatch(/^[a-f0-9]{64}$/);
    expect(now.music.title).toBe('Calm bed');
    expect(now.music.made).toEqual({ mood: 'calm', seed: 5, seconds: 30 });
  });

  it('turns the music off with one change', async () => {
    const p = await withFilm();
    await setBed(p.id, { mood: 'warm', seed: 2 });
    const r = await setBed(p.id, { off: true });
    expect(r.ok).toBe(true);
    const now = (await readProject(p.id))!;
    expect(now.music.asset).toBeNull();
    expect(now.music.made ?? null).toBeNull();
  });

  it('gives a new film a bed by default, but not when the words say no music', async () => {
    const yes = await createProject({ idea: 'a walk along the river' });
    expect((await addDefaultBed(yes.id, yes.idea))?.ok).toBe(true);
    expect((await readProject(yes.id))!.music.made?.mood).toBe(moodFor(yes));
    const no = await createProject({ idea: 'a walk along the river, no music' });
    expect(await addDefaultBed(no.id, no.idea)).toBeNull();
    expect((await readProject(no.id))!.music.asset).toBeNull();
  });
});

describe('bedFileFor', () => {
  it('makes a composed bed again at the length of the film when the film changes length', async () => {
    const p = await withFilm();
    await setBed(p.id, { mood: 'bright', seed: 9 });
    const film = (await readProject(p.id))!;
    const workDir = path.join(root, 'work', p.id);
    const assets = (hash: string) => path.join(root, 'costudio', 'projects', p.id, 'assets', `${hash}.wav`);
    const file = await bedFileFor(film, 12, { workDir, assetPath: (h) => assets(h) });
    expect(file).not.toBeNull();
    const size = (await fs.stat(file!)).size;
    expect(size).toBe(44 + Math.round(12 * SAMPLE_RATE) * 4);
  });

  it('uses the bed as it is when it already fits the film', async () => {
    const p = await withFilm();
    await setBed(p.id, { mood: 'calm', seed: 3 });
    const film = (await readProject(p.id))!;
    const stored = path.join(root, 'stored.wav');
    await fs.writeFile(stored, 'x');
    const file = await bedFileFor(film, film.music.made!.seconds, { workDir: path.join(root, 'w2'), assetPath: () => stored });
    expect(file).toBe(stored);
  });

  it('leaves an uploaded file untouched, however long the film is', async () => {
    const p = await withFilm();
    const upload = wavBytes(composeScore({ mood: 'calm', seconds: 1, seed: 1 }));
    const saved = await storeAsset(p.id, 'sound', upload);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    await changeProject(p.id, { rev: (await readProject(p.id))!.rev, requestId: 'upload-1', by: 'person', ops: [{ op: 'set', fields: { music: { asset: saved.hash, title: 'mine.wav', level: 0.3, made: null } } }] });
    const film = (await readProject(p.id))!;
    expect(film.music.made ?? null).toBeNull();
    const seen: string[] = [];
    const file = await bedFileFor(film, 75, { workDir: path.join(root, 'w3'), assetPath: (h) => (seen.push(h), `/own/${h}.wav`) });
    expect(file).toBe(`/own/${saved.hash}.wav`);
    expect(seen).toEqual([saved.hash]);
  });

  it('is silent when the film has no music at all', async () => {
    const p = await withFilm();
    const film = (await readProject(p.id))!;
    expect(await bedFileFor(film, 10, { workDir: path.join(root, 'w4'), assetPath: () => null })).toBeNull();
  });
});

describe('needsRecompose', () => {
  it('asks for a new bed when the length moved by more than a twentieth of a second', () => {
    expect(needsRecompose({ mood: 'warm', seed: 1, seconds: 10 }, 10.02)).toBe(false);
    expect(needsRecompose({ mood: 'warm', seed: 1, seconds: 10 }, 10.5)).toBe(true);
  });
});
