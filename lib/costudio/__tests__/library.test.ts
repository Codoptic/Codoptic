import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listLibrary, removeFromLibrary, saveToLibrary, placeFromLibrary } from '../library';
import { createProject, readAsset, readProject, restoreFromTrash, trashProject } from '../store';

const SCRATCH = path.join(os.tmpdir(), 'costudio-tests');
let root = '';
let seq = 0;
const rid = () => `lib-req-${++seq}`;
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(24).fill(0)]);
const otherPng = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(24).fill(7)]);

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'library-'));
  process.env.CODOPTIC_STATE_DIR = root;
});

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  await fs.rm(path.join(root, 'costudio'), { recursive: true, force: true });
});

async function film(title: string) {
  return createProject({ idea: 'A bakery opens on Main Street at dawn.', title });
}

describe('library', () => {
  it('saves a place with its picture, and lists it', async () => {
    const saved = await saveToLibrary({ kind: 'place', name: 'The bakery', look: 'warm light, brick wall', picture: png });
    expect(saved.ok).toBe(true);
    const list = await listLibrary();
    expect(list.map((e) => [e.kind, e.name, e.asset !== null])).toEqual([['place', 'The bakery', true]]);
  });

  it('uses an entry in two films: each film holds its own copy of the picture, and the same words', async () => {
    const saved = await saveToLibrary({ kind: 'person', name: 'The baker', look: 'woman, 50s, apron', picture: png });
    if (!saved.ok) throw new Error(saved.error);
    const a = await film('A');
    const b = await film('B');
    const ua = await placeFromLibrary(a.id, saved.entry.id, { rev: a.rev, requestId: rid(), by: 'person' });
    const ub = await placeFromLibrary(b.id, saved.entry.id, { rev: b.rev, requestId: rid(), by: 'person' });
    if (!ua.ok || !ub.ok) throw new Error('use refused');
    expect(ua.reference.asset).toBe(ub.reference.asset);
    expect((await readProject(a.id))!.references[0]).toMatchObject({ name: 'The baker', look: 'woman, 50s, apron', asset: ua.reference.asset });
    expect((await readProject(b.id))!.references[0]!.look).toBe('woman, 50s, apron');
    expect(await readAsset(a.id, ua.reference.asset!)).not.toBeNull();
    expect(await readAsset(b.id, ub.reference.asset!)).not.toBeNull();
  });

  it('a film in the trash never removes a picture that the library uses, and restoring it brings the film back with its picture', async () => {
    const saved = await saveToLibrary({ kind: 'place', name: 'The shop front', look: 'daylight', picture: otherPng });
    if (!saved.ok) throw new Error(saved.error);
    const f = await film('Trashed');
    const used = await placeFromLibrary(f.id, saved.entry.id, { rev: f.rev, requestId: rid(), by: 'person' });
    if (!used.ok) throw new Error(used.error);
    await trashProject(f.id);
    const entryFile = path.join(root, 'costudio', 'library', 'assets', `${saved.entry.asset!.hash}.${saved.entry.asset!.ext}`);
    await expect(fs.stat(entryFile)).resolves.toBeDefined();
    await restoreFromTrash(f.id);
    expect(await readAsset(f.id, used.reference.asset!)).not.toBeNull();
  });

  it('removing an entry keeps every film that used it whole', async () => {
    const saved = await saveToLibrary({ kind: 'look', name: 'Film grain', look: 'soft grain, warm', picture: png });
    if (!saved.ok) throw new Error(saved.error);
    const f = await film('Keeps');
    const used = await placeFromLibrary(f.id, saved.entry.id, { rev: f.rev, requestId: rid(), by: 'person' });
    if (!used.ok) throw new Error(used.error);
    const before = JSON.stringify((await readProject(f.id))!.references);
    const gone = await removeFromLibrary(saved.entry.id);
    expect(gone).toEqual({ ok: true, removed: true });
    expect(await listLibrary()).toEqual([]);
    expect(JSON.stringify((await readProject(f.id))!.references)).toBe(before);
    expect(await readAsset(f.id, used.reference.asset!)).not.toBeNull();
  });

  it('a realistic picture of a real, named person is refused when saved', async () => {
    const saved = await saveToLibrary({ kind: 'person', name: 'Jane Smith', look: 'a realistic photo of Jane Smith at the counter', picture: png });
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.error).toMatch(/named real person/);
    expect(await listLibrary()).toEqual([]);
  });

  it('the same person is refused when used, even from an entry saved before the rule held', async () => {
    // An entry written by an earlier version: its words fail the rule, so use must refuse it too.
    await fs.mkdir(path.join(root, 'costudio', 'library'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'costudio', 'library', 'library.json'),
      JSON.stringify({ entries: [{ id: 'oldperson01', kind: 'person', name: 'Jane Smith', look: 'a realistic photo of Jane Smith', asset: null, at: 1 }] }),
    );
    const f = await film('Refused');
    const used = await placeFromLibrary(f.id, 'oldperson01', { rev: f.rev, requestId: rid(), by: 'person' });
    expect(used.ok).toBe(false);
    expect((await readProject(f.id))!.references).toEqual([]);
  });

  it('a name or look over its limit is refused, and a person with no picture is a plain entry', async () => {
    expect((await saveToLibrary({ kind: 'place', name: 'x'.repeat(61), look: '' })).ok).toBe(false);
    expect((await saveToLibrary({ kind: 'place', name: 'Bakery', look: 'y'.repeat(1201) })).ok).toBe(false);
    const words = await saveToLibrary({ kind: 'person', name: 'The owner', look: 'woman, 50s, apron' });
    expect(words).toMatchObject({ ok: true, entry: { asset: null } });
  });

  it('five saves at the same moment keep all five', async () => {
    const saves = await Promise.all([1, 2, 3, 4, 5].map((n) => saveToLibrary({ kind: 'look', name: `Look ${n}`, look: `style ${n}` })));
    expect(saves.every((r) => r.ok)).toBe(true);
    expect((await listLibrary()).map((e) => e.name).sort()).toEqual(['Look 1', 'Look 2', 'Look 3', 'Look 4', 'Look 5']);
  });

  it('a damaged index is kept beside the library, not overwritten, and the library starts again', async () => {
    await fs.mkdir(path.join(root, 'costudio', 'library'), { recursive: true });
    const file = path.join(root, 'costudio', 'library', 'library.json');
    await fs.writeFile(file, '{"entries": [ this is damaged');
    expect(await listLibrary()).toEqual([]);
    const names = await fs.readdir(path.join(root, 'costudio', 'library'));
    expect(names.some((n) => n.startsWith('library.json.damaged-'))).toBe(true);
    expect((await saveToLibrary({ kind: 'place', name: 'Shop', look: 'bright' })).ok).toBe(true);
    expect((await listLibrary()).map((e) => e.name)).toEqual(['Shop']);
  });

  it('a full disk refuses a picture in plain words and leaves the library as it was', async () => {
    const saved = await saveToLibrary({ kind: 'place', name: 'The corner shop', look: 'a shop front', picture: png, freeBytes: async () => 1024 });
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.error).toMatch(/low on disk space/);
    expect(await listLibrary()).toEqual([]);
  });
});
