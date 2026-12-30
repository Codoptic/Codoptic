import { describe, expect, it } from 'vitest';
import type { Board, Design, DesignElement, DesignNode, Finding } from '../../types';
import { isBrokenBoard, replaceFreeBoard } from '../fallback';
import { createDesignForTest } from './design-fixture';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = []): DesignElement => ({ id, tag, style: {}, children });

function freeDesign(): Design {
  const free: Board = {
    id: 'h1',
    name: 'Ember Roast',
    page: 'p1',
    kind: 'slide',
    x: 0,
    y: 0,
    w: 1920,
    h: 1080,
    root: el('r', 'div', [el('t', 'h1', [{ text: 'Ember Roast' }]), el('s', 'p', [{ text: 'Winter blend from Harbourline Coffee' }])]),
  };
  return { ...createDesignForTest(), boards: [free], tokens: [{ name: 'colour-paper', value: '#f7f4ee', kind: 'colour' }] };
}

const finding = (rule: Finding['rule']): Finding => ({ rule, level: 'fault', board: 'h1', text: 'x' });

describe('a free board that still breaks after its repair is drawn again as the nearest layout', () => {
  it('keeps the words, the id and the place on the canvas, and the look of the design', async () => {
    const d = freeDesign();
    const r = await replaceFreeBoard(d, 'h1');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.board.id).toBe('h1');
    expect(r.board.name).toBe('Ember Roast');
    expect(r.board.fill?.layout).toMatch(/^slide-/);
    expect(JSON.stringify(r.board.root)).toContain('Ember Roast');
    expect(JSON.stringify(r.board.root)).toContain('Winter blend from Harbourline Coffee');
    // The design already has colour-paper; the layout's own value must not replace it.
    expect(r.ops.some((op) => op.op === 'token.put' && 'token' in op && op.token.name === 'colour-paper')).toBe(false);
    expect(r.ops.at(-1)).toMatchObject({ op: 'board.add' });
  });

  it('refuses a board that was made from a layout, because that board is not free HTML', async () => {
    const d = freeDesign();
    d.boards[0] = { ...d.boards[0]!, fill: { layout: 'slide-giant-word', theme: 'paper-serif', size: 'slide', content: {} } };
    const r = await replaceFreeBoard(d, 'h1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/made from a layout already/);
  });

  it('calls a board broken for overlap, covering, empty, outside or composition faults, and not for small type', () => {
    expect(isBrokenBoard([finding('overlap')])).toBe(true);
    expect(isBrokenBoard([finding('empty')])).toBe(true);
    expect(isBrokenBoard([finding('composition')])).toBe(true);
    expect(isBrokenBoard([finding('small-text')])).toBe(false);
    expect(isBrokenBoard([])).toBe(false);
  });
});
