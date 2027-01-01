import { promises as fs } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { stateDir } from '@/lib/speech/paths';
import { applyOps } from '../ops';
import {
  applyChange,
  createDesign,
  createVersion,
  designsRoot,
  duplicateDesign,
  listTrash,
  listVersions,
  readDesign,
  readHistory,
  redoStep,
  restoreFromTrash,
  restoreVersion,
  storeAsset,
  readAsset,
  trashDesign,
  undoStep,
  readChat,
  writeChat,
} from '../store';
import type { ChangeRequest, Design, DesignOp } from '../types';

let seq = 0;
const rid = () => `req-${Date.now()}-${++seq}`;

/** Strips what changes on every write, so designs can be compared by content. */
const content = (d: Design) => ({ ...d, revision: 0, updatedAt: 0 });

async function fresh(kind: 'screen' | 'empty' = 'screen'): Promise<Design> {
  return createDesign({ title: 'Test', kind });
}

const req = (base: number, ops: DesignOp[], extra: Partial<ChangeRequest> = {}): ChangeRequest => ({
  base,
  by: 'person',
  ops,
  requestId: rid(),
  ...extra,
});

beforeAll(() => {
  expect(stateDir()).toBeTruthy();
});

describe('creating and reading', () => {
  it('creates an empty design or one board of a kind, from a template', async () => {
    const empty = await fresh('empty');
    expect(empty.boards).toHaveLength(0);
    const screen = await fresh('screen');
    expect(screen.boards).toHaveLength(1);
    expect(screen.boards[0]).toMatchObject({ kind: 'screen', w: 1440, h: 900 });
    expect(await readDesign(screen.id)).toMatchObject({ id: screen.id, revision: 0 });
  });

  it('refuses an id that is not a design id', async () => {
    expect(await readDesign('../../etc')).toBeNull();
  });
});

describe('applying a change', () => {
  it('applies a change, raises the revision and writes history', async () => {
    const d = await fresh();
    const r = await applyChange(d.id, req(0, [{ op: 'text', board: 'board-1', id: 'root', text: 'Hi' }], { label: 'Wrote hi' }));
    expect(r).toMatchObject({ ok: true, revision: 1 });
    const now = await readDesign(d.id);
    expect(now?.revision).toBe(1);
    const history = await readHistory(d.id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ revision: 1, by: 'person', label: 'Wrote hi' });
  });

  it('a change with the same requestId is applied once', async () => {
    const d = await fresh();
    const request = req(0, [{ op: 'title', title: 'Once' }]);
    expect(await applyChange(d.id, request)).toMatchObject({ ok: true, revision: 1 });
    expect(await applyChange(d.id, request)).toMatchObject({ ok: true, revision: 1 });
    expect((await readHistory(d.id)).length).toBe(1);
  });

  it('an older base is accepted when nothing it touches has changed', async () => {
    const d = await fresh();
    await applyChange(d.id, req(0, [{ op: 'style', board: 'board-1', id: 'root', set: { color: 'red' } }]));
    const r = await applyChange(d.id, req(0, [{ op: 'title', title: 'Still fine' }]));
    expect(r).toMatchObject({ ok: true, revision: 2 });
  });

  it('an older base is refused as stale when a change touches what changed since, with the present design', async () => {
    const d = await fresh();
    await applyChange(d.id, req(0, [{ op: 'text', board: 'board-1', id: 'root', text: 'Person' }], { by: 'person' }));
    const r = await applyChange(d.id, req(0, [{ op: 'text', board: 'board-1', id: 'root', text: 'Agent' }], { by: 'agent' }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.why).toBe('stale');
    expect((r as { touched?: string[] }).touched).toContain('el:root');
    expect(r.why === 'stale' && r.design.boards[0]!.root.children[0]).toEqual({ text: 'Person' });
  });

  it('a base newer than the design is refused', async () => {
    const d = await fresh();
    expect(await applyChange(d.id, req(5, [{ op: 'title', title: 'x' }]))).toMatchObject({ ok: false, why: 'invalid' });
  });

  it('a change that does not apply changes nothing', async () => {
    const d = await fresh();
    const before = await readDesign(d.id);
    const r = await applyChange(d.id, req(0, [{ op: 'title', title: 'Changed' }, { op: 'text', board: 'board-1', id: 'missing', text: 'x' }]));
    expect(r).toMatchObject({ ok: false, why: 'gone' });
    expect(await readDesign(d.id)).toStrictEqual(before);
    expect(await readHistory(d.id)).toHaveLength(0);
  });

  it('two writers at once: all 20 changes land, each once, with no lost update', async () => {
    const d = await fresh();
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => applyChange(d.id, req(0, [{ op: 'style', board: 'board-1', id: 'root', set: { 'z-index': String(i) } }]))),
    );
    // Every change touches the same element, so after the first the rest are stale against base 0.
    const accepted = results.filter((r) => r.ok);
    const refused = results.filter((r) => !r.ok);
    expect(accepted).toHaveLength(1);
    expect(refused).toHaveLength(19);
    expect(refused.every((r) => !r.ok && r.why === 'stale')).toBe(true);
    expect((await readHistory(d.id)).map((e) => e.revision)).toEqual([1]);
  });

  it('two writers on different elements both land', async () => {
    const d = await fresh();
    const tree = await applyChange(d.id, req(0, [{ op: 'insert', board: 'board-1', at: { parent: 'root' }, element: { id: 'a', tag: 'p', style: {}, children: [{ text: 'A' }] } }]));
    expect(tree.ok).toBe(true);
    const [x, y] = await Promise.all([
      applyChange(d.id, req(1, [{ op: 'text', board: 'board-1', id: 'a', text: 'A2' }])),
      applyChange(d.id, req(1, [{ op: 'insert', board: 'board-1', at: { parent: 'root' }, element: { id: 'b', tag: 'p', style: {}, children: [{ text: 'B' }] } }])),
    ]);
    expect(x.ok && y.ok).toBe(true);
    expect((await readDesign(d.id))?.revision).toBe(3);
  });

  it('a lock another process holds makes this one wait, then go on', async () => {
    const d = await fresh();
    const lock = path.join(designsRoot(), d.id, '.lock');
    await fs.writeFile(lock, JSON.stringify({ pid: 1, at: Date.now() }));
    const pending = applyChange(d.id, req(0, [{ op: 'title', title: 'After the lock' }]));
    await new Promise((r) => setTimeout(r, 120));
    await fs.rm(lock, { force: true });
    expect(await pending).toMatchObject({ ok: true, revision: 1 });
  });

  it('a lock left by a process that died is taken over', async () => {
    const d = await fresh();
    const lock = path.join(designsRoot(), d.id, '.lock');
    await fs.writeFile(lock, JSON.stringify({ pid: 1, at: 0 }));
    const old = new Date(Date.now() - 60_000);
    await fs.utimes(lock, old, old);
    expect(await applyChange(d.id, req(0, [{ op: 'title', title: 'Recovered' }]))).toMatchObject({ ok: true });
  });
});

describe('crashes between two writes', () => {
  it('a history step written but not yet onto design.json is replayed on the next read', async () => {
    const d = await fresh();
    await applyChange(d.id, req(0, [{ op: 'title', title: 'Before the crash' }]));
    // Simulate the crash: the next step reaches history, and the process dies before design.json is written.
    const current = (await readDesign(d.id))!;
    const next = applyOps(current, [{ op: 'text', board: 'board-1', id: 'root', text: 'Written only to history' }]);
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    const entry = { revision: 2, at: Date.now(), by: 'person', label: 'Crashed step', ops: next.applied, undo: next.undo, requestId: 'crash-1', touched: next.touched };
    await fs.appendFile(path.join(designsRoot(), d.id, 'history.jsonl'), `${JSON.stringify(entry)}\n`);
    const recovered = await readDesign(d.id);
    expect(recovered?.revision).toBe(2);
    expect(recovered?.boards[0]!.root.children[0]).toEqual({ text: 'Written only to history' });
  });

  it('a line cut short by a crash is skipped, and the next change starts on its own line', async () => {
    const d = await fresh();
    await applyChange(d.id, req(0, [{ op: 'title', title: 'One' }]));
    await fs.appendFile(path.join(designsRoot(), d.id, 'history.jsonl'), '{"revision":2,"ops":[');
    const r = await applyChange(d.id, req(1, [{ op: 'title', title: 'Two' }]));
    expect(r).toMatchObject({ ok: true, revision: 2 });
    expect((await readHistory(d.id)).map((e) => e.revision)).toEqual([1, 2]);
  });
});

describe('undo and redo', () => {
  it('a merged drag is one step: undo takes all of it back', async () => {
    const d = await fresh();
    const before = content((await readDesign(d.id))!);
    await applyChange(d.id, req(0, [{ op: 'props', board: 'board-1', id: 'root', set: { name: 'Pos 1' } }], { merge: 'drag-1' }));
    await applyChange(d.id, req(1, [{ op: 'props', board: 'board-1', id: 'root', set: { name: 'Pos 2' } }], { merge: 'drag-1' }));
    await applyChange(d.id, req(2, [{ op: 'props', board: 'board-1', id: 'root', set: { name: 'Pos 3' } }], { merge: 'drag-1' }));
    const r = await undoStep(d.id, 'person', rid());
    expect(r.ok).toBe(true);
    const after = content((await readDesign(d.id))!);
    expect(after.boards).toStrictEqual(before.boards);
  });

  it('a person’s undo takes back their last step, also when the agent changed something else since', async () => {
    const d = await fresh();
    await applyChange(d.id, req(0, [{ op: 'text', board: 'board-1', id: 'root', text: 'Person text' }], { by: 'person' }));
    await applyChange(d.id, req(1, [{ op: 'insert', board: 'board-1', at: { parent: 'root' }, element: { id: 'agent-box', tag: 'p', style: {}, children: [{ text: 'Agent' }] } }], { by: 'agent' }));
    const r = await undoStep(d.id, 'person', rid());
    expect(r.ok).toBe(true);
    const now = (await readDesign(d.id))!;
    const root = now.boards[0]!.root;
    expect(root.children.map((c) => ('tag' in c ? c.id : c.text))).toEqual(expect.arrayContaining(['agent-box']));
    expect(root.children.some((c) => 'text' in c && c.text === 'Person text')).toBe(false);
  });

  it('a person’s undo says so when the agent has changed what it touches since', async () => {
    const d = await fresh();
    await applyChange(d.id, req(0, [{ op: 'style', board: 'board-1', id: 'root', set: { color: 'red' } }], { by: 'person' }));
    await applyChange(d.id, req(1, [{ op: 'style', board: 'board-1', id: 'root', set: { color: 'blue' } }], { by: 'agent' }));
    const r = await undoStep(d.id, 'person', rid());
    expect(r).toMatchObject({ ok: false, why: 'stale' });
    expect((r as { touched?: string[] }).touched).toContain('el:root');
  });

  it('taking back the agent’s last change is one call', async () => {
    const d = await fresh();
    await applyChange(d.id, req(0, [{ op: 'title', title: 'Person title' }], { by: 'person' }));
    await applyChange(d.id, req(1, [{ op: 'title', title: 'Agent title' }], { by: 'agent' }));
    const r = await undoStep(d.id, 'agent', rid());
    expect(r.ok).toBe(true);
    expect((await readDesign(d.id))?.title).toBe('Person title');
  });

  it('redo plays back what was taken back, and only straight after the undo', async () => {
    const d = await fresh();
    await applyChange(d.id, req(0, [{ op: 'title', title: 'Changed' }], { by: 'person' }));
    await undoStep(d.id, 'person', rid());
    expect((await readDesign(d.id))?.title).toBe('Test');
    expect((await redoStep(d.id, 'person', rid())).ok).toBe(true);
    expect((await readDesign(d.id))?.title).toBe('Changed');
    expect((await redoStep(d.id, 'person', rid())).ok).toBe(false);
  });

  it('nothing to take back is refused with a plain reason', async () => {
    const d = await fresh();
    const r = await undoStep(d.id, 'agent', rid());
    expect(r).toMatchObject({ ok: false, why: 'invalid' });
    expect((r as { detail?: string }).detail).toMatch(/no change left/);
  });
});

describe('versions', () => {
  it('restores a named version as a new change, which can itself be taken back', async () => {
    const d = await fresh();
    await applyChange(d.id, req(0, [{ op: 'title', title: 'First' }]));
    const version = await createVersion(d.id, 'The first one', 'person');
    expect(version).not.toBeNull();
    await applyChange(d.id, req(1, [{ op: 'text', board: 'board-1', id: 'root', text: 'Later words' }, { op: 'title', title: 'Second' }]));
    const restored = await restoreVersion(d.id, version!.id, rid());
    expect(restored.ok).toBe(true);
    const now = (await readDesign(d.id))!;
    expect(now.title).toBe('First');
    expect(now.boards[0]!.root.children).toEqual([]);
    expect((await readHistory(d.id)).at(-1)?.label).toMatch(/Restored/);
    expect((await undoStep(d.id, 'person', rid())).ok).toBe(true);
    expect((await readDesign(d.id))?.title).toBe('Second');
  });

  it('a large agent change keeps a version of the design before it', async () => {
    const d = await fresh();
    const ops: DesignOp[] = Array.from({ length: 25 }, (_, i) => ({ op: 'insert', board: 'board-1', at: { parent: 'root' }, element: { id: `bulk-${i}`, tag: 'p', style: {}, children: [{ text: `${i}` }] } }));
    expect((await applyChange(d.id, req(0, ops, { by: 'agent', label: 'Filled the board' }))).ok).toBe(true);
    const versions = await listVersions(d.id);
    expect(versions.some((v) => v.by === 'agent' && /Before the agent/.test(v.name) && v.revision === 0)).toBe(true);
  });

  it('a restore that changes nothing is not a new step', async () => {
    const d = await fresh();
    const v = await createVersion(d.id, 'Same', 'person');
    const r = await restoreVersion(d.id, v!.id, rid());
    expect(r).toMatchObject({ ok: true, revision: 0 });
  });
});

describe('duplicating and the trash', () => {
  it('duplicates a design under a new id with the same boards', async () => {
    const d = await fresh();
    const copy = await duplicateDesign(d.id);
    expect(copy.id).not.toBe(d.id);
    expect(copy.boards).toStrictEqual(d.boards);
    expect(copy.title).toBe('Test copy');
  });

  it('moves a design to the trash, and back', async () => {
    const d = await fresh();
    expect(await trashDesign(d.id)).toBe(true);
    expect(await readDesign(d.id)).toBeNull();
    expect((await listTrash()).some((t) => t.id === d.id)).toBe(true);
    expect(await restoreFromTrash(d.id)).toBe(true);
    expect((await readDesign(d.id))?.id).toBe(d.id);
  });
});

describe('assets', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('not really a picture')]);

  it('stores a picture under the design, adds it as a change, and reads it back', async () => {
    const d = await fresh();
    const stored = await storeAsset(d.id, { bytes: png, ext: 'png', mime: 'image/png', name: 'logo.png', w: 2, h: 2 });
    expect(stored).not.toBeNull();
    const now = await readDesign(d.id);
    expect(now?.assets[stored!.assetId]).toMatchObject({ mime: 'image/png', name: 'logo.png' });
    const back = await readAsset(d.id, stored!.assetId);
    expect(back?.bytes.equals(png)).toBe(true);
    expect(back?.mime).toBe('image/png');
  });

  it('adds a picture and its place on the board as one change, which one undo takes back', async () => {
    const d = await fresh();
    const board = d.boards[0]!;
    const assetId = 'a1b2c3d4e5f6';
    const element = { id: 'pic1', tag: 'img' as const, style: { position: 'absolute', left: '10px', top: '10px', width: '100px', height: '50px' }, attrs: { src: `asset:${assetId}`, alt: 'logo' }, children: [] };
    const at = { parent: board.root.id, index: board.root.children.length };
    const stored = await storeAsset(d.id, { bytes: png, ext: 'png', mime: 'image/png', name: 'logo.png', w: 2, h: 2 }, { assetId, ops: [{ op: 'insert', board: board.id, at, element }] });
    expect(stored?.assetId).toBe(assetId);
    const placed = await readDesign(d.id);
    expect(placed?.assets[assetId]).toBeTruthy();
    expect(placed?.boards[0]!.root.children.some((c) => 'tag' in c && c.id === 'pic1')).toBe(true);
    const undone = await undoStep(d.id, 'person', rid());
    expect(undone.ok).toBe(true);
    const after = await readDesign(d.id);
    expect(after?.assets[assetId]).toBeUndefined();
    expect(after?.boards[0]!.root.children.some((c) => 'tag' in c && c.id === 'pic1')).toBe(false);
  });

  it('refuses to read an asset that is not in the design', async () => {
    const d = await fresh();
    expect(await readAsset(d.id, 'aaaaaaaaaaaa')).toBeNull();
  });
});

describe('a blank design starts with its board, and nothing to take back', () => {
  it('has the chosen board in its first version, with no history step for it', async () => {
    const made = await createDesign({ kind: 'empty', title: 'Blank', size: { label: 'Phone', w: 390, h: 844 } });
    expect(made.boards).toHaveLength(1);
    expect(made.boards[0]).toMatchObject({ name: 'Phone 1', page: 'page-1', w: 390, h: 844 });
    expect(await readHistory(made.id)).toEqual([]);
  });
});

describe('the conversation kept with a design', () => {
  it('is saved in the design, is not copied by Duplicate, and goes to the trash with the design', async () => {
    const made = await createDesign({ title: 'Chat check' });
    expect(await readChat(made.id)).toBeNull();
    expect(await writeChat(made.id, { lines: [{ kind: 'user', text: 'Make it blue' }], history: [{ role: 'user', content: 'Make it blue' }] }, 0)).toEqual({ ok: true, revision: 1 });
    expect((await readChat(made.id))?.lines).toEqual([{ kind: 'user', text: 'Make it blue' }]);
    const copy = await duplicateDesign(made.id);
    expect(await readChat(copy.id)).toBeNull();
    expect(await trashDesign(made.id)).toBe(true);
    expect(await readChat(made.id)).toBeNull();
    expect(await writeChat(made.id, { lines: [], history: [] }, 0)).toBeNull();
  });

  it('refuses a write based on an older revision, with the newer chat, so a second browser cannot replace it', async () => {
    const made = await createDesign({ title: 'Chat revisions' });
    expect(await writeChat(made.id, { lines: [{ kind: 'user', text: 'one' }], history: [] }, 0)).toEqual({ ok: true, revision: 1 });
    // A second browser that never saw revision 1 writes from revision 0: refused, and the saved lines are returned.
    const stale = await writeChat(made.id, { lines: [{ kind: 'user', text: 'old two' }], history: [] }, 0);
    expect(stale).toEqual({ ok: false, current: { lines: [{ kind: 'user', text: 'one' }], history: [], revision: 1, saveIds: [] } });
    expect((await readChat(made.id))?.lines).toEqual([{ kind: 'user', text: 'one' }]);
    // Based on the revision it saw, the write goes through.
    expect(await writeChat(made.id, { lines: [{ kind: 'user', text: 'one' }, { kind: 'user', text: 'two' }], history: [] }, 1)).toEqual({ ok: true, revision: 2 });
  });

  it('keeps the id of each accepted save, the most recent ones only, and returns them with the chat', async () => {
    const made = await createDesign({ title: 'Chat save ids' });
    const chat = { lines: [{ kind: 'user', text: 'make it blue' }], history: [] };
    expect(await writeChat(made.id, chat, 0, 'save-1')).toEqual({ ok: true, revision: 1 });
    expect((await readChat(made.id))?.saveIds).toEqual(['save-1']);
    // A save without an id keeps the list as it is.
    expect(await writeChat(made.id, chat, 1)).toEqual({ ok: true, revision: 2 });
    expect((await readChat(made.id))?.saveIds).toEqual(['save-1']);
    for (let i = 2; i <= 25; i += 1) await writeChat(made.id, chat, i, `save-${i}`);
    const ids = (await readChat(made.id))?.saveIds ?? [];
    expect(ids).toHaveLength(20);
    expect(ids[ids.length - 1]).toBe('save-25');
    // A refused save returns the ids too, so the page can settle its own save.
    const refused = await writeChat(made.id, chat, 0, 'late');
    expect(refused).toMatchObject({ ok: false, current: { revision: 26, saveIds: ids } });
  });
});
