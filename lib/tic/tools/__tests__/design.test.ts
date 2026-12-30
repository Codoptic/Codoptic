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
    const action = await tool!.assess({ brief: 'A poster for the night market' }, ctx());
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

  it('refuses in a private chat, before any model call', async () => {
    let called = false;
    const [tool] = designTools({ folder, turn: async () => { called = true; return { reason: 'answered', text: '' }; } });
    const out = await tool!.run({ brief: 'Anything' }, ctx({ private: true }));
    expect(out.failed).toBe(true);
    expect(called).toBe(false);
  });

  it('refuses a design id that is not one of ours', async () => {
    const [tool] = designTools({ folder, turn: fakeTurn });
    const out = await tool!.run({ brief: 'Hello', design: 'not-a-design' }, ctx());
    expect(out.failed).toBe(true);
  });
});
