import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Board, Design, DesignOp, HistoryEntry } from '../../types';

// The browser and the store are replaced with an in-memory design, so repairBoards runs its real decisions without Chromium.
const state = vi.hoisted(() => ({ design: null as unknown, history: [] as unknown[] }));

vi.mock('../../look/draw', () => ({
  openBrowser: async () => ({}),
  closeBrowser: async () => undefined,
  drawBoard: async (_d: unknown, boardId: string) => ({ boxes: { board: boardId, revision: 1, boxes: {} }, covers: {}, missingPictures: [], height: 100, png: undefined }),
}));

vi.mock('../../store', () => ({
  readDesign: async () => structuredClone(state.design),
  readHistory: async (_id: string, since = 0) => (state.history as Array<{ revision: number }>).filter((e) => e.revision > since),
  applyChange: async (_id: string, req: { base: number; ops: DesignOp[] }) => {
    const d = state.design as Design;
    let boards = [...d.boards];
    for (const op of req.ops) {
      if (op.op === 'board.remove') boards = boards.filter((b) => b.id !== op.board);
      if (op.op === 'board.add') boards.splice(op.index ?? boards.length, 0, op.board);
    }
    state.design = { ...d, boards, revision: d.revision + 1 };
    return { ok: true, revision: d.revision + 1, applied: req.ops };
  },
}));

const layoutRepair = vi.hoisted(() => ({ repairLayoutByCode: vi.fn() }));
vi.mock('../layout-repair', () => layoutRepair);

import { repairBoards } from '../repair';
import { adjustedBoardIds } from '../adjusted';
import { contentOfBoard } from '../fill';
import { findLayout } from '../../layouts';

const made = (): Board => ({
  id: 'b1', name: 'Pricing', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844, fill: { layout: 'web-hero', theme: 'cobalt', size: 'desktop', content: {} },
  root: { id: 'b1-root', tag: 'div', style: {}, children: [{ id: 'title', tag: 'h1', style: { color: '#c00000' }, children: [{ text: 'Plans' }] }] },
} as unknown as Board);

beforeEach(() => {
  layoutRepair.repairLayoutByCode.mockReset();
  // The layout repair would draw the board again from its layout: the colour the person asked for is lost.
  layoutRepair.repairLayoutByCode.mockImplementation(async () => ({
    changed: true, layout: 'web-hero', ops: [{ op: 'board.remove', board: 'b1' }, { op: 'board.add', board: { ...made(), root: { id: 'b1-root', tag: 'div', style: {}, children: [{ id: 'title', tag: 'h1', style: {}, children: [{ text: 'Plans' }] }] } }, index: 0 }], faults: [], advice: [],
  }));
  state.design = { format: 1, id: 'd1', title: 'Demo', revision: 7, pages: [{ id: 'p1', name: 'Page 1' }], boards: [made()], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
});

describe('the layout repair after a request', () => {
  it('leaves a new board alone when the request adjusted it after making it', async () => {
    // Revision 6 was the request's start, so this board was made in the request, then given a colour in revision 7.
    state.history = [
      { revision: 6, ops: [{ op: 'board.add', board: made(), index: 0 }], label: 'Added Pricing' } as unknown as HistoryEntry,
      { revision: 7, ops: [{ op: 'style', board: 'b1', id: 'title', set: { color: '#c00000' } }], label: 'Changed 1 element on Pricing' } as unknown as HistoryEntry,
    ];
    const adjusted = adjustedBoardIds(state.history as HistoryEntry[], state.design as Design);
    expect([...adjusted]).toEqual(['b1']);
    await repairBoards('d1', ['b1'], { ask: async () => false, was: () => undefined, adjusted: (id) => adjusted.has(id) });
    expect(layoutRepair.repairLayoutByCode).not.toHaveBeenCalled();
    expect(((state.design as Design).boards[0]!.root.children[0] as { style: Record<string, string> }).style.color).toBe('#c00000');
  });

  it('still lays out a new board that was only made, as before', async () => {
    state.history = [{ revision: 6, ops: [{ op: 'board.add', board: made(), index: 0 }], label: 'Added Pricing' } as unknown as HistoryEntry];
    const adjusted = adjustedBoardIds(state.history as HistoryEntry[], state.design as Design);
    expect(adjusted.size).toBe(0);
    await repairBoards('d1', ['b1'], { ask: async () => false, was: () => undefined, adjusted: (id) => adjusted.has(id) });
    expect(layoutRepair.repairLayoutByCode).toHaveBeenCalledTimes(1);
  });
});

describe('what counts as an adjustment (ordinary cases that must stay as they were)', () => {
  const entry = (ops: unknown[]) => ({ revision: 1, ops, label: 'x' } as unknown as HistoryEntry);
  const cases: Array<[string, HistoryEntry[]]> = [
    ['a board made from a layout', [entry([{ op: 'board.add', board: made(), index: 0 }])]],
    ['a blank board filled by writing a board over it', [entry([{ op: 'board.remove', board: 'b1' }, { op: 'board.add', board: made(), index: 0 }])]],
    ['a board given another layout', [entry([{ op: 'board.remove', board: 'b1' }, { op: 'board.add', board: made(), index: 0 }])]],
    ['tokens set for the design', [entry([{ op: 'token.put', token: { name: 'colour-accent', value: '#2255cc', kind: 'colour' } }])]],
    ['a change to a different board', [entry([{ op: 'style', board: 'b2', id: 'title', set: { color: '#111111' } }])]],
    ['nothing at all', []],
  ];
  for (const [name, entries] of cases) {
    it(`does not count ${name}`, () => {
      expect(adjustedBoardIds(entries, state.design as Design).has('b1')).toBe(false);
    });
  }
});

describe('changes a redraw keeps, or that only try to make the words fit', () => {
  const slot = findLayout('web-hero')!.slots.find((item) => item.kind === 'text')!.name;
  const el = (id: string, name?: string) => ({ id, tag: 'p', style: {}, children: [{ text: 'Words' }], ...(name ? { name } : {}) });
  const design = () => ({ boards: [{ ...made(), root: { id: 'b1-root', tag: 'div', style: {}, children: [el('said', slot), el('loose')] } }] }) as unknown as Design;
  const adjusts = (op: DesignOp) => adjustedBoardIds([{ revision: 7, ops: [op], label: 'x' } as unknown as HistoryEntry], design()).has('b1');

  it.each<[string, DesignOp, boolean]>([
    ['new words in a text slot', { op: 'text', board: 'b1', id: 'said', text: 'Better words' }, false],
    ['smaller type and tighter spacing', { op: 'style', board: 'b1', id: 'said', set: { 'font-size': '20px', 'padding-top': '4px', 'line-height': '1.1' } }, false],
    ['new words in an element the layout does not know', { op: 'text', board: 'b1', id: 'loose', text: 'Note' }, true],
    ['a colour', { op: 'style', board: 'b1', id: 'said', set: { color: '#c00000' } }, true],
    ['a colour together with a size', { op: 'style', board: 'b1', id: 'said', set: { 'font-size': '20px', color: '#c00000' } }, true],
    ['a picture placed in it', { op: 'attrs', board: 'b1', id: 'said', set: { src: 'asset:a1' } }, true],
    ['an element taken away', { op: 'remove', board: 'b1', id: 'loose' }, true],
  ])('%s', (_name, op, counted) => expect(adjusts(op)).toBe(counted));

  it('is true of what a redraw reads: the slot\'s words come from the board', () => {
    expect(contentOfBoard(design().boards[0]!)?.content[slot]).toBe('Words');
  });
});
