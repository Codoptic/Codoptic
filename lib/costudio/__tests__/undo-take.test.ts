import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apply } from '../ops';
import { changeProject, createProject, readAsset, readProject, storeAsset, undoChange } from '../store';

// Undo of "add a take" must take the take back. The media file stays on disk: it may be used elsewhere.
const SCRATCH = path.join(os.tmpdir(), 'costudio-undo-take');
let root = '';
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(24).fill(0)]);

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'undo-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('undo of add a take', () => {
  it('takes the take back off the shot, and keeps its picture file', async () => {
    const p = await createProject({ idea: 'A bakery opens at dawn.', title: 'Bakery' });
    const stored = await storeAsset(p.id, 'picture', png);
    if (!stored.ok) throw new Error('the picture should be kept');
    await changeProject(p.id, { rev: 0, requestId: 'u1', by: 'person', ops: [{ op: 'add_shot', shot: { id: 'shot0000001', picture: 'door', seconds: 4 } }] });
    const take = { id: 'take00000001', kind: 'still', asset: stored.hash, mime: 'image/png', width: 1920, height: 1080, by: 'test', prompt: 'door', costCents: 0, at: 1 };
    const added = await changeProject(p.id, { rev: 1, requestId: 'u2', by: 'person', ops: [{ op: 'add_take', shot: 'shot0000001', take, use: true }] });
    expect(added.ok).toBe(true);
    expect((await readProject(p.id))!.shots[0]!.takes.map((t) => t.id)).toEqual(['take00000001']);

    const undone = await undoChange(p.id, 'person');
    expect(undone.ok).toBe(true);
    const after = (await readProject(p.id))!.shots[0]!;
    expect(after.takes).toEqual([]);
    expect(after.still).toBeNull();
    expect(await readAsset(p.id, stored.hash)).not.toBeNull();
  });

  it('does not let the model remove a take: only undo may', () => {
    const p = { id: 'p', rev: 0, title: 'x', shots: [{ id: 's1', takes: [{ id: 't1', kind: 'still', asset: 'a', prompt: '' }], still: null, clip: null }] } as unknown as Parameters<typeof apply>[0];
    const refused = apply(p, [{ op: 'remove_take', shot: 's1', take: 't1' }]);
    expect(refused.ok).toBe(false);
  });
});
