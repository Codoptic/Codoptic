import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { environmentReport } from '../environment';
import { cachedSpoken } from '../spoken';
import { voiceCacheKey } from '../voice';
import { changeProject, createProject, historyOf as history, listProjects, onProjectChange, redoChange, storeAsset, undoChange } from '../store';

const SCRATCH = '/private/tmp/claude-502/s/189133563012/scratchpad/c3join';
let root = '';
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(24).fill(0)]);

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'wiring-'));
  process.env.CODOPTIC_STATE_DIR = root;
});

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  await fs.rm(path.join(root, 'costudio'), { recursive: true, force: true });
});

describe('change events carry the request that caused them', () => {
  it('sends the request id of a person change, so the window that made it can ignore its own echo', async () => {
    const p = await createProject({ idea: 'A bakery opens at dawn.' });
    const seen: string[] = [];
    const stop = onProjectChange(p.id, (e) => seen.push(e.requestId));
    await changeProject(p.id, { rev: 0, requestId: 'win-a-1', by: 'person', ops: [{ op: 'add_shot', shot: { picture: 'door' } }] });
    stop();
    expect(seen).toEqual(['win-a-1']);
  });

  it('keeps the request id of an undo and of a redo, and an undo takes exactly one step', async () => {
    const p = await createProject({ idea: 'A bakery opens at dawn.' });
    await changeProject(p.id, { rev: 0, requestId: 'r1', by: 'person', ops: [{ op: 'add_shot', shot: { picture: 'door' } }] });
    const seen: Array<{ requestId: string; rev: number }> = [];
    const stop = onProjectChange(p.id, (e) => seen.push({ requestId: e.requestId, rev: e.rev }));
    const undone = await undoChange(p.id, 'person', 'undo-1');
    expect(undone.ok).toBe(true);
    expect((undone.ok && undone.project.shots.length) || 0).toBe(0);
    const redone = await redoChange(p.id, 'person', 'redo-1');
    stop();
    expect(redone.ok).toBe(true);
    expect((redone.ok && redone.project.shots.length) || 0).toBe(1);
    expect(seen.map((e) => e.requestId)).toEqual(['undo-1', 'redo-1']);
  });
});

describe('history of a film', () => {
  it('says whether a person can undo or redo, and flips after an undo', async () => {
    const p = await createProject({ idea: 'A bakery opens at dawn.' });
    expect(await history(p.id)).toEqual({ canUndo: false, canRedo: false });
    await changeProject(p.id, { rev: 0, requestId: 'h1', by: 'person', ops: [{ op: 'add_shot', shot: { picture: 'door' } }] });
    expect(await history(p.id)).toEqual({ canUndo: true, canRedo: false });
    await undoChange(p.id, 'person', 'h2');
    expect(await history(p.id)).toEqual({ canUndo: false, canRedo: true });
  });
});

describe('a film summary for the start page', () => {
  it('gives the planned seconds, the shot count and the poster (the still of the first shot that has one)', async () => {
    const p = await createProject({ idea: 'A bakery opens at dawn.', title: 'Bakery' });
    const stored = await storeAsset(p.id, 'picture', png);
    if (!stored.ok) throw new Error('the picture should be kept');
    const take = { id: 'take00000001', kind: 'still', asset: stored.hash, mime: 'image/png', width: 1920, height: 1080, by: 'test', prompt: 'door', costCents: 0, at: 1 };
    await changeProject(p.id, { rev: 0, requestId: 's1', by: 'person', ops: [{ op: 'add_shot', shot: { id: 'shot0000001', picture: 'door', seconds: 4 } }, { op: 'add_shot', shot: { id: 'shot0000002', picture: 'street', seconds: 6 } }] });
    const again = await listProjects();
    expect(again[0]).toMatchObject({ id: p.id, title: 'Bakery', shots: 2, seconds: 10, poster: null, idea: 'A bakery opens at dawn.' });
    await changeProject(p.id, { rev: 1, requestId: 's2', by: 'person', ops: [{ op: 'add_take', shot: 'shot0000001', take, use: true }] });
    const withPoster = await listProjects();
    expect(withPoster[0]?.poster).toBe(stored.hash);
  });
});

describe('what this Mac can do', () => {
  it('reports ffmpeg missing with the one command to run, and a picture maker when one is set up', async () => {
    const missing = await environmentReport({ platform: 'darwin', hasFfmpeg: () => false, picture: async () => ({ why: 'No picture maker is set up.' }) });
    expect(missing).toEqual({ ffmpeg: false, finder: true, ffmpegCommand: 'brew install ffmpeg', picture: { ok: false, why: 'No picture maker is set up.' } });
    const ready = await environmentReport({ platform: 'darwin', hasFfmpeg: () => true, picture: async () => ({ label: 'Local picture model' }) });
    expect(ready).toMatchObject({ ffmpeg: true, picture: { ok: true, label: 'Local picture model' } });
  });

  it('does not offer Finder off the Mac', async () => {
    const other = await environmentReport({ platform: 'linux', hasFfmpeg: () => true, picture: async () => ({ why: 'none' }) });
    expect(other.finder).toBe(false);
  });
});

describe('the spoken timing of a film', () => {
  it('reads the real spoken length of a line from the voice files already made, and gives nothing for a line not yet spoken', async () => {
    const dir = path.join(root, 'work', 'abc');
    const voice = 'Samantha';
    const text = 'Every morning the same route.';
    const key = voiceCacheKey({ text, voice, rate: 170 });
    await fs.mkdir(path.join(dir, 'speech'), { recursive: true });
    await fs.writeFile(path.join(dir, 'speech', `${key}.json`), JSON.stringify({ file: 'x.wav', seconds: 2.5, words: [{ text: 'Every', start: 0, end: 0.5 }], voice, rate: 170, method: 'syllables-over-voiced-span', key }));
    const project = {
      shots: [
        { id: 's1', line: text },
        { id: 's2', line: 'Not yet spoken.' },
        { id: 's3', line: '' },
      ],
      voice: { name: voice, rate: 170 },
    } as unknown as Parameters<typeof cachedSpoken>[0];
    const spoken = await cachedSpoken(project, { cacheDir: dir, voice });
    expect(Object.keys(spoken)).toEqual(['s1']);
    expect(spoken.s1?.seconds).toBe(2.5);
  });
});
