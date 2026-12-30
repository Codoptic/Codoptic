import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deck } from '../../samples/deck';
import { app } from '../../samples/app';
import { buildSample } from '../../samples/build';
import { applyChange, createDesign, readDesign } from '../../store';
import type { DesignOp } from '../../types';
import { repairBoards, repairMessage } from '../repair';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-repair-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

async function designFrom(sample: typeof deck | typeof app): Promise<string> {
  const { design } = buildSample(sample);
  const made = await createDesign({ title: 'Repair check' });
  const ops = [...design.tokens.map((token) => ({ op: 'token.put', token })), ...design.pages.map((page) => ({ op: 'page.put', page })), ...design.boards.map((board) => ({ op: 'board.add', board }))] as DesignOp[];
  const saved = await applyChange(made.id, { base: made.revision, by: 'person', ops, label: 'Add', requestId: `rep-${made.id}` });
  if (!saved.ok) throw new Error('setup');
  return made.id;
}

describe('the look-and-fix step after a turn', () => {
  it('sends nothing to the agent for a board with no faults', async () => {
    const id = await designFrom(app);
    const asked: string[] = [];
    const out = await repairBoards(id, ['b1'], { ask: async (m) => { asked.push(m); return false; } });
    expect(out.b1?.faults).toEqual([]);
    expect(out.b1?.status).toBe('clean');
    expect(asked).toEqual([]);
  }, 120_000);

  it('sends a fault to the agent once, and stops when the agent changes nothing', async () => {
    const { design } = buildSample(deck);
    const id = await designFrom(deck);
    // Plant a fault: a footer that names another company.
    const saved = await applyChange(id, { base: (await readDesign(id))!.revision, by: 'person', ops: [{ op: 'text', board: 'b1', id: 's1-f1', text: 'Harbour Lane Studio' }], label: 'Plant', requestId: `plant-${id}` });
    expect(saved.ok).toBe(true);
    expect(design.boards.length).toBeGreaterThan(0);
    const asked: string[] = [];
    const out = await repairBoards(id, ['b1'], { ask: async (m) => { asked.push(m); return false; } });
    expect(out.b1?.status).toBe('no-change');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('footer-name');
    expect(asked[0]).toContain('Do not change anything else');
  });

  it('frames the message as data about the design', () => {
    const msg = repairMessage('b2', 1, [{ rule: 'overflow', level: 'fault', board: 'b2', element: 'x', text: 'Words are cut off.' }], []);
    expect(msg).toContain('round 1 of 3');
    expect(msg).toContain('fault overflow on x: Words are cut off.');
  });
});
