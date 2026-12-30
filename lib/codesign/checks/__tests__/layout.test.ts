import { describe, expect, it } from 'vitest';
import type { Board, BoardBoxes, Design, DesignElement, DesignNode } from '../../types';
import { checkDesign } from '../index';
import { composition, emptyBands, footerName, namesIn, spacing } from '../layout';
import { buildCtx } from '../context';

const txt = (text: string): DesignNode => ({ text });
const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}, name?: string): DesignElement => ({ id, tag, style, children, ...(name ? { name } : {}) });

function slide(root: DesignElement, boards: Array<Partial<Board>> = []): Design {
  const board: Board = { id: 'b1', name: 'Growth', page: 'p1', kind: 'slide', x: 0, y: 0, w: 1280, h: 720, root, ...boards[0] };
  return { format: 1, id: 'd1', title: 'Deck', revision: 1, pages: [{ id: 'p1', name: 'P' }], boards: [board], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
}

/** A measured board from a list of element id -> box. Boxes not listed are not measured. */
function measure(boxes: Record<string, { x: number; y: number; w: number; h: number; size?: number }>): BoardBoxes {
  const full = Object.fromEntries(Object.entries(boxes).map(([id, b]) => [id, { scrollW: b.w, scrollH: b.h, ...b }]));
  return { board: 'b1', revision: 1, boxes: full };
}

describe('the empty band on a slide', () => {
  it('finds the largest band between content boxes', () => {
    const bands = emptyBands({ id: 'x', h: 720 } as Board, [{ top: 0, bottom: 100 }, { top: 300, bottom: 320 }, { top: 310, bottom: 400 }]);
    expect(bands[0]).toEqual({ from: 400, to: 720 });
  });

  it('flags a slide whose content stops high, and says where it stops', () => {
    const d = slide(el('root', 'div', [el('title', 'h1', [txt('Growth is slowing')]), el('note', 'p', [txt('Three clients left.')])]));
    const m = measure({ title: { x: 80, y: 120, w: 900, h: 120, size: 88 }, note: { x: 80, y: 260, w: 600, h: 40, size: 24 } });
    const found = composition(buildCtx(d, [m]));
    expect(found).toEqual([expect.objectContaining({ rule: 'composition', level: 'advice', board: 'b1' })]);
    expect(found[0]?.text).toMatch(/content stops at 300 px, 42% of the way down/);
  });

  it('flags a gap inside the content, with the band in px and percent', () => {
    const d = slide(el('root', 'div', [el('title', 'h1', [txt('Growth')]), el('chart', 'img', [], {}, 'chart')]));
    // Title at the top, the chart from 520 px to the bottom: a 300 px gap between them.
    const m = measure({ title: { x: 80, y: 60, w: 900, h: 120, size: 88 }, chart: { x: 80, y: 480, w: 1120, h: 200 } });
    const found = composition(buildCtx(d, [m]));
    expect(found.some((f) => /empty band of 300 px \(42% of the slide\) between 180 and 480 px/.test(f.text))).toBe(true);
  });

  it('does not count the footer as content, so a footer does not hide an empty slide', () => {
    const d = slide(el('root', 'div', [el('title', 'h1', [txt('Growth')]), el('foot', 'p', [txt('Tidewater Studio')], {}, 'footer')]));
    const m = measure({ title: { x: 80, y: 60, w: 900, h: 120, size: 88 }, foot: { x: 80, y: 670, w: 300, h: 20, size: 14 } });
    expect(composition(buildCtx(d, [m])).some((f) => /stops at 180 px/.test(f.text))).toBe(true);
  });

  it('does not flag a slide whose content reaches across the height', () => {
    const d = slide(el('root', 'div', [el('title', 'h1', [txt('Growth')]), el('chart', 'img', [], {}, 'chart')]));
    const m = measure({ title: { x: 80, y: 60, w: 900, h: 120, size: 88 }, chart: { x: 80, y: 220, w: 1120, h: 440 } });
    expect(composition(buildCtx(d, [m]))).toEqual([]);
  });

  it('does not judge a screen or a poster this way', () => {
    const d = slide(el('root', 'div', [el('title', 'h1', [txt('Hi')])]), [{ kind: 'screen', w: 390, h: 844 }]);
    const m = measure({ title: { x: 20, y: 20, w: 200, h: 40, size: 24 } });
    expect(composition(buildCtx(d, [m]))).toEqual([]);
  });
});

describe('a label too close to its heading', () => {
  it('flags a small label pressed against the heading under it', () => {
    const d = slide(el('root', 'div', [el('kicker', 'p', [txt('Board pack')]), el('head', 'h2', [txt('Choices')])]));
    const m = measure({ kicker: { x: 80, y: 100, w: 200, h: 16, size: 13 }, head: { x: 80, y: 116, w: 500, h: 90, size: 72 } });
    expect(spacing(buildCtx(d, [m]))).toEqual([expect.objectContaining({ rule: 'spacing', element: 'kicker' })]);
  });

  it('does not flag a label with room above its heading', () => {
    const d = slide(el('root', 'div', [el('kicker', 'p', [txt('Board pack')]), el('head', 'h2', [txt('Choices')])]));
    const m = measure({ kicker: { x: 80, y: 100, w: 200, h: 16, size: 13 }, head: { x: 80, y: 160, w: 500, h: 90, size: 72 } });
    expect(spacing(buildCtx(d, [m]))).toEqual([]);
  });
});

describe('the footer name', () => {
  it('finds the company names in a block of text', () => {
    expect(namesIn('Tidewater Studio: the 2027 plan')).toEqual(['Tidewater Studio']);
    expect(namesIn('Harbour Lane Studio · 1 / 5')).toEqual(['Harbour Lane Studio']);
    expect(namesIn('The Tidewater Bakery, 14 Harbour Lane')).toEqual(['Tidewater Bakery']);
  });

  it('faults a footer that names a different studio from the title', () => {
    const d = slide(el('root', 'div', [el('title', 'h1', [txt('Tidewater Studio: the 2027 plan')]), el('foot', 'p', [txt('Harbour Lane Studio')], {}, 'footer')]));
    const m = measure({ title: { x: 80, y: 120, w: 900, h: 120, size: 88 }, foot: { x: 80, y: 670, w: 300, h: 20, size: 14 } });
    const found = checkDesign({ design: d, measured: [m] }).filter((f) => f.rule === 'footer-name');
    expect(found).toEqual([expect.objectContaining({ level: 'fault', element: 'foot' })]);
    expect(found[0]?.text).toMatch(/"Harbour Lane Studio".*"Tidewater Studio"/);
  });

  it('passes a footer that uses the same name', () => {
    const d = slide(el('root', 'div', [el('title', 'h1', [txt('Tidewater Studio: the 2027 plan')]), el('foot', 'p', [txt('Tidewater Studio')], {}, 'footer')]));
    const m = measure({ title: { x: 80, y: 120, w: 900, h: 120, size: 88 }, foot: { x: 80, y: 670, w: 300, h: 20, size: 14 } });
    expect(footerName(buildCtx(d, [m]))).toEqual([]);
  });
});

describe('text covered by something drawn on top', () => {
  it('faults the text, and names what covers it, from the covers the look step gave', () => {
    const d = slide(el('root', 'div', [el('title', 'h1', [txt('Hello')]), el('dot', 'div', [], { background: '#b84' })]));
    const m = measure({ title: { x: 80, y: 120, w: 300, h: 100, size: 88 }, dot: { x: 200, y: 100, w: 200, h: 200 } });
    const found = checkDesign({ design: d, measured: [m], covers: { b1: { title: ['dot'] } } }).filter((f) => f.rule === 'covered');
    expect(found).toEqual([expect.objectContaining({ level: 'fault', element: 'title' })]);
    expect(found[0]?.text).toMatch(/covered by/);
  });

  it('says nothing when no covers were measured', () => {
    const d = slide(el('root', 'div', [el('title', 'h1', [txt('Hello')])]));
    expect(checkDesign({ design: d, measured: [measure({ title: { x: 80, y: 120, w: 300, h: 100, size: 88 } })] }).some((f) => f.rule === 'covered')).toBe(false);
  });
});
