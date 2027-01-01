import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listLibrary, renameInLibrary, saveShotToLibrary, saveToLibrary, placeFromLibrary } from '../library';
import { changeProject, createProject, readProject } from '../store';

const SCRATCH = path.join(os.tmpdir(), 'costudio-tests');
let root = '';
let seq = 0;
const rid = () => `libscr-req-${++seq}`;

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'libscreens-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
beforeEach(async () => {
  await fs.rm(path.join(root, 'costudio'), { recursive: true, force: true });
});

async function filmWithShot(picture: string) {
  const p = await createProject({ idea: 'A bakery opens on Main Street at dawn.', title: 'Bakery' });
  const added = await changeProject(p.id, { rev: p.rev, requestId: rid(), by: 'person', ops: [{ op: 'add_shot', shot: { id: 'shotone', name: 'The baker', picture } }] });
  if (!added.ok) throw new Error(added.error);
  return (await readProject(p.id))!;
}

describe('library on the screen: rename, save from a shot, use in a shot', () => {
  it('renames an entry, and refuses a name that makes a real, named person', async () => {
    const saved = await saveToLibrary({ kind: 'place', name: 'The bakery', look: 'warm light' });
    if (!saved.ok) throw new Error(saved.error);
    expect(await renameInLibrary(saved.entry.id, 'The bread shop')).toMatchObject({ ok: true, entry: { name: 'The bread shop' } });
    expect((await listLibrary())[0]!.name).toBe('The bread shop');
    const person = await saveToLibrary({ kind: 'person', name: 'The baker', look: 'woman, 50s, apron' });
    if (!person.ok) throw new Error(person.error);
    const refused = await renameInLibrary(person.entry.id, 'Jane Smith');
    expect(refused.ok).toBe(true);
    const words = await saveToLibrary({ kind: 'look', name: 'Jane Smith look', look: 'a realistic photo of Jane Smith at the counter' });
    expect(words.ok).toBe(false);
    if (!words.ok) expect(words.error).toMatch(/named real person/);
    expect(await renameInLibrary('unknownid01', 'New name')).toMatchObject({ ok: false, error: 'There is no such library entry.' });
  });

  it('saves a shot\'s words as a look, and refuses a real person from a shot in the same words as a shot', async () => {
    const f = await filmWithShot('A woman in her fifties, apron, warm bakery light');
    const saved = await saveShotToLibrary(f.id, { shot: 'shotone', kind: 'person', name: 'The baker' });
    expect(saved).toMatchObject({ ok: true, entry: { kind: 'person', name: 'The baker', look: 'A woman in her fifties, apron, warm bakery light' } });
    const real = await filmWithShot('a realistic photo of Jane Smith at the counter');
    const refused = await saveShotToLibrary(real.id, { shot: 'shotone', kind: 'person', name: 'Jane Smith' });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatch(/named real person/);
    expect(await saveShotToLibrary(f.id, { shot: 'nope', kind: 'person', name: 'x' })).toMatchObject({ ok: false, error: 'There is no such shot.' });
  });

  it('uses an entry in a shot as one change: the reference and the shot\'s place in it', async () => {
    const saved = await saveToLibrary({ kind: 'person', name: 'The baker', look: 'woman, 50s, apron' });
    if (!saved.ok) throw new Error(saved.error);
    const f = await filmWithShot('The baker at the counter');
    const used = await placeFromLibrary(f.id, saved.entry.id, { rev: f.rev, requestId: rid(), by: 'person', shot: 'shotone' });
    if (!used.ok) throw new Error(used.error);
    const after = (await readProject(f.id))!;
    expect(after.rev).toBe(f.rev + 1);
    expect(after.shots[0]!.references).toEqual([`lib-${saved.entry.id}`]);
    expect(after.references.map((r) => r.id)).toEqual([`lib-${saved.entry.id}`]);
  });
});
