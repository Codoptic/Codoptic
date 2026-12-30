import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDesign } from '@/lib/codesign/store';
import { designTools } from '../design';
import type { ToolContext } from '../../tool';

let root: string;
let folder: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tic-design-'));
  folder = path.join(root, 'Tic');
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const ctx = (extra: Partial<ToolContext> = {}): ToolContext => ({ ticId: 'tic-test', via: 'chat' as ToolContext['via'], ...extra });

/** A fake turn: it changes nothing and answers at once, so no model is called. */
const fakeTurn = async () => ({ reason: 'answered' as const, text: 'Made a poster with one headline.' });

describe("Tic's design tool", () => {
  it('asks for a change approval, and says what it will save', async () => {
    const [tool] = designTools({ folder, turn: fakeTurn });
    const action = await tool!.assess!({ brief: 'A poster for the night market' }, {});
    expect(action).toMatchObject({ kind: 'change', target: 'design' });
    expect(action.preview).toContain('Tic folder');
  });

  it('makes a picture of the first board in Tic folder and gives the link', async () => {
    const made = await createDesign({ title: 'Poster check', kind: 'poster' });
    const [tool] = designTools({ folder, turn: fakeTurn, linkBase: '/codesign' });
    const out = await tool!.run({ brief: 'Night market poster', design: made.id }, ctx());
    expect(out.failed).toBeUndefined();
    expect(out.text).toContain(`/codesign/${made.id}`);
    expect(out.files).toHaveLength(1);
    const bytes = await readFile(out.files![0]!.path);
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(out.files![0]!.path.startsWith(folder + path.sep)).toBe(true);
  });

  it('refuses a private chat when no local model is running, before any model call', async () => {
    let called = false;
    const [tool] = designTools({ folder, localModel: async () => null, turn: async () => { called = true; return { reason: 'answered', text: '' }; } });
    const out = await tool!.run({ brief: 'Anything' }, ctx({ private: true }));
    expect(out.failed).toBe(true);
    expect(out.text).toContain('none is running');
    expect(called).toBe(false);
  });

  it('uses the local model in a private chat, and never the cloud route', async () => {
    const seen: unknown[] = [];
    const made = await createDesign({ title: 'Private check', kind: 'poster' });
    const [tool] = designTools({ folder, localModel: async () => ({ endpoint: 'http://127.0.0.1:9/v1', model: 'local-test' }), turn: async (_id, input) => { seen.push(input); return { reason: 'answered', text: 'Done.' }; } });
    const out = await tool!.run({ brief: 'Poster', design: made.id }, ctx({ incognito: true }));
    expect(out.failed).toBeUndefined();
    expect(seen).toEqual([expect.objectContaining({ providerId: 'local', endpoint: 'http://127.0.0.1:9/v1', model: 'local-test' })]);
  });

  it('says Changed: no when the turn changed nothing, and Changed: yes when it did', async () => {
    const made = await createDesign({ title: 'Changed check', kind: 'poster' });
    const [noChange] = designTools({ folder, turn: fakeTurn });
    expect((await noChange!.run({ brief: 'Look', design: made.id }, ctx())).text).toContain('Changed: no');
    const [yes] = designTools({ folder, turn: async () => ({ reason: 'answered', text: 'Done.', saved: { ok: true, revision: 2, applied: [] } as never }) });
    expect((await yes!.run({ brief: 'Change', design: made.id }, ctx())).text).toContain('Changed: yes');
  }, 120_000);

  it('comes back as a PDF as well as the picture when the design has several boards', async () => {
    const { buildSample } = await import('@/lib/codesign/samples/build');
    const { deck } = await import('@/lib/codesign/samples/deck');
    const { applyChange } = await import('@/lib/codesign/store');
    const { design } = buildSample(deck);
    const made = await createDesign({ title: 'Deck check' });
    const saved = await applyChange(made.id, { base: made.revision, by: 'person', ops: [...design.tokens.map((token) => ({ op: 'token.put', token })), ...design.pages.map((page) => ({ op: 'page.put', page })), ...design.boards.map((board) => ({ op: 'board.add', board }))] as never, label: 'Add', requestId: `deck-${made.id}` });
    expect(saved.ok).toBe(true);
    const [tool] = designTools({ folder, turn: fakeTurn });
    const out = await tool!.run({ brief: 'Deck', design: made.id }, ctx());
    expect(out.files?.map((f) => f.mime)).toEqual(['image/png', 'application/pdf']);
    const pdf = await readFile(out.files![1]!.path);
    expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
  }, 120_000);

  it('refuses a design id that is not one of ours', async () => {
    const [tool] = designTools({ folder, turn: fakeTurn });
    const out = await tool!.run({ brief: 'Hello', design: 'not-a-design' }, ctx());
    expect(out.failed).toBe(true);
  });
});
