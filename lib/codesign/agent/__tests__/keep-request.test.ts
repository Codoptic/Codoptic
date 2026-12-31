/** A repair keeps what the person asked for, and leaves everything else as it was. Drawn in a real browser. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import { applyChange, createDesign, readDesign } from '../../store';
import type { Board, DesignElement } from '../../types';
import { largestThatFits, sizeNotes, sizeOf } from '../ease';
import type { AgentEvent, TurnStream } from '../loop';
import { runTurnWithRepair } from '../repair';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-keep-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const scripted = (steps: Array<{ text?: string; calls?: ToolCall[] }>): TurnStream => {
  let i = 0;
  return async function* () {
    const step = steps[i++] ?? { text: 'Nothing to do.' };
    const turn: AssistantTurn = { text: step.text ?? '', toolCalls: step.calls ?? [], stopReason: step.calls ? 'tool_use' : 'end_turn' };
    yield { type: 'final', turn } as ChatWithToolsStreamEvent;
  };
};
const call = (name: string, input: Record<string, unknown>): ToolCall => ({ id: `${name}-${Math.random()}`, name, input });
const POSTER = { title: 'Miller Street Bakery Open Day', date: 'Saturday 7 March 2027', time: '8 am', place: 'Miller Street Bakery', cta: 'Free sourdough tasting' };

/** A poster drawn from the layout of the live trial, and its board as saved. */
async function poster() {
  const made = await createDesign({ title: 'Open day' });
  await runTurnWithRepair(made.id, { message: 'A poster for the bakery', providerId: 'openai' } as never, () => undefined, undefined, undefined,
    scripted([{ calls: [call('fill_board', { name: 'Poster 1', layout: 'poster-blocks', theme: 'paper-serif', content: POSTER })] }, { text: 'Made the poster.' }]));
  const d = (await readDesign(made.id))!;
  const board = d.boards.find((b) => b.name === 'Poster 1')!;
  expect(board?.fill?.layout).toBe('poster-blocks');
  return { id: made.id, board };
}
const ask = async (id: string, message: string, steps: Parameters<typeof scripted>[0]) => {
  const events: AgentEvent[] = [];
  const out = await runTurnWithRepair(id, { message, providerId: 'openai' } as never, (e) => events.push(e), undefined, undefined, scripted(steps));
  return { out, events, design: (await readDesign(id))! };
};
const grow = (board: Board, size: number) => ({ calls: [call('change_elements', { board: board.id, changes: [{ id: 'date', style: { 'font-size': `${size}px` } }] })] });

describe('a size the person asked for', () => {
  it('ends bigger, on the same board, when the size asked for does not fit and the repair would undo it', async () => {
    const { id, board } = await poster();
    const was = sizeOf(board, 'date')!;
    const { out, design } = await ask(id, 'Make the date bigger', [grow(board, 170), { text: 'Made the date 170 px.' }, grow(board, was - 6), { text: 'Fixed.' }]);
    const now = design.boards.find((b) => b.id === board.id)!;
    expect(sizeOf(now, 'date')!).toBeGreaterThan(was * 1.2);
    expect(sizeOf(now, 'date')!).toBeLessThan(170);
    expect(out.repair[board.id]!.status).toBe('clean');
    expect([now.w, now.h, now.fill?.layout]).toEqual([board.w, board.h, 'poster-blocks']);
    expect(sizeOf(now, 'title')).toBe(sizeOf(board, 'title'));
    expect(out.turn.text).not.toContain('170');
    expect(out.turn.text).toMatch(/"Saturday 7 March 2027" is \d+ px \(it was \d+\): the largest that fits/);
  }, 120_000);

  it('leaves a board the request did not touch exactly as it was, faults and all', async () => {
    const { id, board } = await poster();
    const base = (await readDesign(id))!;
    const other: Board = structuredClone({ ...board, id: 'mine', name: 'Mine', x: board.x + board.w + 80 });
    const title = (other.root as DesignElement);
    const find = (el: DesignElement): DesignElement | undefined => (el.id === 'title' ? el : el.children.reduce<DesignElement | undefined>((hit, c) => hit ?? ('tag' in c ? find(c) : undefined), undefined));
    find(title)!.style['font-size'] = '400px';
    expect((await applyChange(id, { base: base.revision, by: 'person', ops: [{ op: 'board.add', board: other }], label: 'Mine', requestId: `mine-${id}` })).ok).toBe(true);
    const before = JSON.stringify((await readDesign(id))!.boards.find((b) => b.id === 'mine'));
    const { design } = await ask(id, 'Make the date a little bigger', [grow(board, sizeOf(board, 'date')! + 2), { text: 'Done.' }]);
    expect(JSON.stringify(design.boards.find((b) => b.id === 'mine'))).toBe(before);
  }, 120_000);
});

describe('the largest size that fits', () => {
  const board = { root: { id: 'root', tag: 'div', style: {}, children: [{ id: 'date', tag: 'h2', style: { 'font-size': '100px' }, children: [{ text: '7 March' }] }] } } as unknown as Board;
  const range = [{ id: 'date', from: 50, to: 100, words: '7 March' }];
  it('is found between the old size and the asked one, and is nothing when no growth fits', async () => {
    const best = await largestThatFits(board, range, async (b) => sizeOf(b, 'date')! <= 80);
    expect(sizeOf(best!, 'date')!).toBeGreaterThan(76);
    expect(sizeOf(best!, 'date')!).toBeLessThanOrEqual(80);
    expect(await largestThatFits(board, range, async () => false)).toBeUndefined();
  });
  it('is said only when it is not the size asked for', () => {
    expect(sizeNotes(board, range)).toEqual([]);
  });
});
