import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilmJobError } from '../film';
import { makeFilm, type FilmJobEnv } from '../filmJob';
import { judge, type Measured } from '../check';
import type { StoredJob } from '../jobs';
import type { Take } from '../types';
import { project, shot } from './fixtures';

const take = (id: string, asset: string): Take => ({ id, kind: 'still', asset, mime: 'image/png', width: 1920, height: 1080, by: 'test', prompt: '', costCents: 0, at: 1 });
const film = project({ id: 'aaaaaaaaaaaaaaaa', shots: [shot('s1', { takes: [take('t1', 'one'), take('t2', 'unused')], still: 't1' })], music: { asset: 'song', title: 'Song', level: 0.3 } });
const job = { id: 'b'.repeat(16), project: film.id, kind: 'film', format: '16:9', draft: true, state: 'running', progress: null, says: '', at: 1, by: 'person' } as StoredJob;

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'costudio-film-'));
  file = path.join(dir, 'film.mp4');
  await writeFile(file, 'film bytes');
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

function env(over: Partial<FilmJobEnv> = {}): FilmJobEnv {
  return {
    readProject: async () => film,
    readAsset: async (_id, hash) => ({ path: `/assets/${hash}` }),
    storeAsset: async () => ({ ok: true, hash: 'stored' }),
    workDirOf: () => dir,
    render: async () => ({ file, plan: { placed: [], total: 4 }, bytes: 10, pieces: [], timings: { speechMs: 0, overlaysMs: 0, piecesMs: 0, joinMs: 0, totalMs: 0 } }) as never,
    check: async () => ({ findings: [{ level: 'ok', text: 'Fine.' }], measured: {} as Measured, poster: '' }) as never,
    ...over,
  };
}
const ctx = (signal = new AbortController().signal) => ({ signal, says: vi.fn(async () => undefined) });

describe('the film job', () => {
  it('gives the renderer only the files the film uses, and keeps the finished film', async () => {
    const asked: string[] = [];
    let given: Parameters<NonNullable<FilmJobEnv['render']>>[0] | undefined;
    const base = env();
    const run = makeFilm(env({
      readAsset: async (_id, hash) => { asked.push(hash); return { path: `/assets/${hash}` }; },
      render: async (input, opts) => { given = input; return base.render!(input, opts); },
    }));
    expect(await run(job, ctx())).toEqual({ ok: true, result: { asset: 'stored', seconds: 4, bytes: 10 } });
    expect(asked.sort()).toEqual(['one', 'song']);
    expect(given?.draft).toBe(true);
    expect(given?.assetPath('one')).toBe('/assets/one');
    expect(given?.assetPath('unused')).toBeNull();
  });

  it('does not hand over a film that fails its check, and says why', async () => {
    const store = vi.fn();
    const run = makeFilm(env({ storeAsset: store, check: async () => ({ findings: [{ level: 'fail', text: 'Shot 2 is silent.' }, { level: 'warn', text: 'Quiet.' }] }) as never }));
    expect(await run(job, ctx())).toEqual({ ok: false, says: 'The film was made, but it did not pass its check: Shot 2 is silent.' });
    expect(store).not.toHaveBeenCalled();
  });

  it('passes on the plain reason a film could not be made', async () => {
    const run = makeFilm(env({ render: async () => { throw new FilmJobError('Shot "Open" has no picture yet.', 'failed'); } }));
    expect(await run(job, ctx())).toEqual({ ok: false, says: 'Shot "Open" has no picture yet.' });
  });

  it('keeps nothing when it is stopped while the film is being checked', async () => {
    const stop = new AbortController();
    const store = vi.fn();
    const run = makeFilm(env({ storeAsset: store, check: async () => { stop.abort(); return { findings: [] } as never; } }));
    expect(await run(job, ctx(stop.signal))).toEqual({ ok: false, says: 'Stopped.' });
    expect(store).not.toHaveBeenCalled();
  });
});

describe('a film with no sound', () => {
  const quiet: Measured = { seconds: 4, planSeconds: 4, width: 960, height: 540, expectWidth: 960, expectHeight: 540, fps: 30, pix: 'yuv420p', vcodec: 'h264', acodec: 'aac', lufs: NaN, truePeak: NaN, black: [], freeze: [], silence: [], plannedHolds: [], plannedFades: [], voiced: [] };
  it('passes when it has no voice and no music', () => {
    expect(judge(quiet).filter((f) => f.level !== 'ok')).toEqual([]);
  });
  it('fails when a line should be heard', () => {
    expect(judge({ ...quiet, voiced: [{ shot: 's1', start: 0, end: 2, silentFraction: 1 }] }).some((f) => f.level === 'fail')).toBe(true);
  });
});
