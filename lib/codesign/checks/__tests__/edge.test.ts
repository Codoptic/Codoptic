import { describe, expect, it } from 'vitest';
import type { Board, BoardBoxes, Design, DesignElement, DesignNode } from '../../types';
import { checkDesign } from '../index';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], extra: Partial<DesignElement> = {}): DesignElement => ({ id, tag, style: {}, children, ...extra });
const txt = (text: string): DesignNode => ({ text });
const box = (x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}) => ({ x, y, w, h, scrollW: w, scrollH: h, ...extra });

function board(kind: Board['kind'], w: number, h: number, children: DesignNode[]): Board {
  return { id: 'b1', name: 'Board b1', page: 'p1', kind, x: 0, y: 0, w, h, root: el('b1-root', 'div', children, { style: { background: '#ffffff' } }) };
}
function design(b: Board): Design {
  return { format: 1, id: 'd1', title: 'Test', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [b], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
}
const run = (b: Board, boxes: Record<string, ReturnType<typeof box>>) => checkDesign({ design: design(b), measured: [{ board: b.id, revision: 1, boxes } as BoardBoxes] });

describe('edge: words too close to the board edge', () => {
  it('is quiet when the words sit inside the margin', () => {
    const b = board('slide', 960, 540, [el('h', 'h1', [txt('Soil sensors')])]);
    const hits = run(b, { 'b1-root': box(0, 0, 960, 540), h: box(60, 60, 500, 80, { size: 48, colour: 'rgb(0,0,0)', font: 'Arial', lines: 1 }) }).filter((f) => f.rule === 'edge');
    expect(hits).toEqual([]);
  });

  it('gives advice when words run to 4 px of the edge', () => {
    const b = board('slide', 960, 540, [el('h', 'h1', [txt('Soil sensors')])]);
    const hits = run(b, { 'b1-root': box(0, 0, 960, 540), h: box(4, 60, 500, 80, { size: 48, colour: 'rgb(0,0,0)', font: 'Arial', lines: 1 }) }).filter((f) => f.rule === 'edge');
    expect(hits.map((f) => f.level)).toEqual(['advice']);
  });
});

describe('composition: a poster or social picture used less than 55% down', () => {
  const content = (kind: Board['kind']) => board(kind, 1080, 1350, [el('h', 'h1', [txt('Jazz night')]), el('p', 'p', [txt('Friday 12 June')])]);
  it('is quiet when the content reaches down the board', () => {
    const b = content('poster');
    const hits = run(b, { 'b1-root': box(0, 0, 1080, 1350), h: box(60, 80, 900, 200, { size: 120, colour: 'rgb(0,0,0)', font: 'Arial', lines: 2 }), p: box(60, 1100, 900, 60, { size: 40, colour: 'rgb(0,0,0)', font: 'Arial', lines: 1 }) }).filter((f) => f.rule === 'composition');
    expect(hits).toEqual([]);
  });

  it('gives advice when the content stops high on the poster', () => {
    const b = content('poster');
    const hits = run(b, { 'b1-root': box(0, 0, 1080, 1350), h: box(60, 80, 900, 200, { size: 120, colour: 'rgb(0,0,0)', font: 'Arial', lines: 2 }), p: box(60, 300, 900, 60, { size: 40, colour: 'rgb(0,0,0)', font: 'Arial', lines: 1 }) }).filter((f) => f.rule === 'composition');
    expect(hits.map((f) => f.level)).toEqual(['advice']);
  });
});
