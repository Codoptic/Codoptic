import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createProject,
  createVersion,
  duplicateProject,
  listProjects,
  listTrash,
  listVersions,
  onProjectChange,
  readAsset,
  readProject,
  redoChange,
  restoreFromTrash,
  restoreVersion,
  storeAsset,
  trashProject,
  undoChange,
  changeProject,
} from '../store';

const SCRATCH = path.join(os.tmpdir(), 'costudio-tests');
let root = '';
let seq = 0;
const rid = () => `req-${++seq}`;
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(24).fill(0)]);

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'store-'));
  process.env.CODOPTIC_STATE_DIR = root;
});

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  await fs.rm(path.join(root, 'costudio'), { recursive: true, force: true });
});

async function film() {
  return createProject({ idea: 'A bakery opens on Main Street at dawn.', title: 'Bakery' });
}

describe('projects', () => {
  it('creates a project from one sentence, reads it back and lists it', async () => {
    const p = await film();
    expect(p.idea).toBe('A bakery opens on Main Street at dawn.');
    expect(p.shots).toEqual([]);
    expect(p.budgetCents).toBe(0);
    expect(await readProject(p.id)).toEqual(p);
    expect((await listProjects()).map((x) => x.id)).toEqual([p.id]);
  });

  it('applies a change once when the same request is sent twice, and refuses an old revision', async () => {
    const p = await film();
    const req = { rev: p.rev, requestId: rid(), by: 'person' as const, ops: [{ op: 'add_shot', shot: { picture: 'the door at dawn', seconds: 4 } }] };
    const first = await changeProject(p.id, req);
    const again = await changeProject(p.id, req);
    expect(first.ok && again.ok).toBe(true);
    expect((await readProject(p.id))!.shots).toHaveLength(1);
    expect((await readProject(p.id))!.rev).toBe(1);

    const stale = await changeProject(p.id, { rev: 0, requestId: rid(), by: 'agent', ops: [{ op: 'add_shot', shot: { picture: 'x' } }] });
    expect(stale).toMatchObject({ ok: false, why: 'stale' });
    expect((await readProject(p.id))!.shots).toHaveLength(1);
  });

  it('refuses a bad change and leaves the project as it was, with a plain sentence', async () => {
    const p = await film();
    const bad = await changeProject(p.id, { rev: p.rev, requestId: rid(), by: 'person', ops: [{ op: 'set_shot', id: 'nope', fields: {} }] });
    expect(bad).toMatchObject({ ok: false, why: 'invalid' });
    expect((await readProject(p.id))!.rev).toBe(0);
  });

  it('two changes sent at the same time: one is applied, the other is refused as stale', async () => {
    const p = await film();
    const a = changeProject(p.id, { rev: 0, requestId: rid(), by: 'person', ops: [{ op: 'add_shot', shot: { picture: 'a' } }] });
    const b = changeProject(p.id, { rev: 0, requestId: rid(), by: 'agent', ops: [{ op: 'add_shot', shot: { picture: 'b' } }] });
    const results = await Promise.all([a, b]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.why === 'stale')).toHaveLength(1);
    expect((await readProject(p.id))!.shots).toHaveLength(1);
  });

  it('tells a screen about each change', async () => {
    const p = await film();
    const seen: number[] = [];
    const off = onProjectChange(p.id, (e) => seen.push(e.rev));
    await changeProject(p.id, { rev: 0, requestId: rid(), by: 'person', ops: [{ op: 'set', fields: { look: 'warm' } }] });
    off();
    await changeProject(p.id, { rev: 1, requestId: rid(), by: 'person', ops: [{ op: 'set', fields: { look: 'cool' } }] });
    expect(seen).toEqual([1]);
  });
});

describe('undo and redo, kept apart for the person and the agent', () => {
  it('undoes the agent only when the agent asks, and the person only their own', async () => {
    const p = await film();
    await changeProject(p.id, { rev: 0, requestId: rid(), by: 'person', ops: [{ op: 'set', fields: { look: 'warm film' } }] });
    await changeProject(p.id, { rev: 1, requestId: rid(), by: 'agent', ops: [{ op: 'set', fields: { purpose: 'Open the shop' } }] });

    const agentUndo = await undoChange(p.id, 'agent');
    expect(agentUndo.ok).toBe(true);
    let now = (await readProject(p.id))!;
    expect(now.purpose).toBe('');
    expect(now.look).toBe('warm film');

    const personUndo = await undoChange(p.id, 'person');
    expect(personUndo.ok).toBe(true);
    now = (await readProject(p.id))!;
    expect(now.look).toBe('');

    const redo = await redoChange(p.id, 'person');
    expect(redo.ok).toBe(true);
    expect((await readProject(p.id))!.look).toBe('warm film');
  });

  it('says there is nothing to undo, in one line', async () => {
    const p = await film();
    expect(await undoChange(p.id, 'person')).toMatchObject({ ok: false, why: 'invalid', error: 'There is nothing to undo.' });
  });
});

describe('versions, duplicate and trash', () => {
  it('keeps a named version and puts the film back to it, keeping a copy of what was replaced', async () => {
    const p = await film();
    await changeProject(p.id, { rev: 0, requestId: rid(), by: 'person', ops: [{ op: 'set', fields: { title: 'First cut' } }] });
    const v = await createVersion(p.id, 'First cut');
    await changeProject(p.id, { rev: 1, requestId: rid(), by: 'person', ops: [{ op: 'set', fields: { title: 'Second cut' } }] });
    expect((await listVersions(p.id)).map((x) => x.name)).toContain('First cut');
    await restoreVersion(p.id, v.id);
    expect((await readProject(p.id))!.title).toBe('First cut');
    expect((await listVersions(p.id)).map((x) => x.name)).toContain('Before restore');
  });

  it('duplicates a film with its own id, and trashes and restores it', async () => {
    const p = await film();
    const copy = await duplicateProject(p.id);
    expect(copy.id).not.toBe(p.id);
    expect(copy.title).toBe('Bakery (copy)');
    await trashProject(p.id);
    expect((await listProjects()).map((x) => x.id)).toEqual([copy.id]);
    expect((await listTrash()).map((x) => x.id)).toEqual([p.id]);
    await restoreFromTrash(p.id);
    expect((await listProjects()).map((x) => x.id).sort()).toEqual([p.id, copy.id].sort());
  });
});

describe('assets', () => {
  it('stores a picture under its hash, and reads it back with its type', async () => {
    const p = await film();
    const a = await storeAsset(p.id, 'picture', png);
    if (!a.ok) throw new Error(a.reason);
    expect(a.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(a.mime).toBe('image/png');
    const again = await storeAsset(p.id, 'picture', png);
    expect(again.ok && again.hash).toBe(a.hash);
    const file = await readAsset(p.id, a.hash);
    expect(file).toMatchObject({ mime: 'image/png', size: png.byteLength });
  });

  it('refuses text dressed up as a picture, and an id that is not a hash', async () => {
    const p = await film();
    const bad = await storeAsset(p.id, 'picture', new TextEncoder().encode('not a picture'));
    expect(bad).toMatchObject({ ok: false });
    expect(await readAsset(p.id, '../../etc/passwd')).toBeNull();
  });
});
