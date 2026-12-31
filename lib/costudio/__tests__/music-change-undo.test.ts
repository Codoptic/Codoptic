import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setBed } from '../bed';
import { changeProject, createProject, readProject, storeAsset, undoChange } from '../store';

// The person uploaded their own music, then pressed Change and chose a mood. Take back must bring the uploaded file back.
const SCRATCH = path.join(os.tmpdir(), 'costudio-music-undo');
let root = '';
// A WAV header is enough for the sound check: RIFF, a size, then WAVE.
const wav = Uint8Array.from([...Buffer.from('RIFF'), 36, 0, 0, 0, ...Buffer.from('WAVE'), ...new Array(28).fill(0)]);

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'music-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('Change on uploaded music', () => {
  it('can be taken back to the uploaded file with the existing undo', async () => {
    const p = await createProject({ idea: 'A bakery opens on Main Street at dawn.', title: 'Bakery' });
    const uploaded = await storeAsset(p.id, 'sound', wav);
    if (!uploaded.ok) throw new Error('the sound should be kept');
    const up = await changeProject(p.id, { rev: p.rev, requestId: 'mu1', by: 'person', ops: [{ op: 'set', fields: { music: { asset: uploaded.hash, title: 'my-song.mp3', level: 0.3, made: null } } }] });
    expect(up.ok).toBe(true);
    const changed = await setBed(p.id, { mood: 'calm', seed: 7 }, 'mu2');
    expect(changed.ok, JSON.stringify(changed).slice(0, 200)).toBe(true);
    expect((await readProject(p.id))!.music.title).not.toBe('my-song.mp3');

    const undone = await undoChange(p.id, 'person');
    expect(undone.ok).toBe(true);
    expect(await readProject(p.id)).toMatchObject({ music: { asset: uploaded.hash, title: 'my-song.mp3', made: null } });
  }, 60_000);
});
