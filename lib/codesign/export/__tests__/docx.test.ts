import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { DesignElement, DesignNode } from '../../types';
import { exportWord, nearestTheme, wordNotes, wordPlan } from '../docx';
import { readZip } from '../zip';

// A 1 by 1 PNG, as a design stores a picture: its bytes as a data address.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], extra: Partial<DesignElement> = {}): DesignElement => ({ id, tag, style: {}, children, ...extra });

function sample(rootChildren: DesignNode[], background?: string) {
  const design = newDesign('0123456789abcdef', 'Plan <b>&</b>', 'screen', 0);
  const board = design.boards[0]!;
  board.name = 'Home';
  board.root.children = rootChildren;
  if (background) board.root.style['background-color'] = background;
  return design;
}

describe('the Word plan from a design', () => {
  it('keeps the words in reading order, with headings, lists, tables and pictures', () => {
    const design = sample([
      el('t', 'h1', [{ text: 'Quarterly plan' }]),
      el('p', 'p', [{ text: 'First paragraph.' }]),
      el('ul', 'ul', [el('li1', 'li', [{ text: 'One' }]), el('li2', 'li', [{ text: 'Two' }])]),
      el('tb', 'table', [el('tr1', 'tr', [el('c1', 'th', [{ text: 'Item' }]), el('c2', 'th', [{ text: 'Cost' }])]), el('tr2', 'tr', [el('c3', 'td', [{ text: 'Desk' }]), el('c4', 'td', [{ text: '40' }])])]),
      el('pic', 'img', [], { attrs: { src: 'asset:hero', alt: 'Hero picture' } }),
    ]);
    const plan = wordPlan(design, [design.boards[0]!.id], { hero: PNG });
    const blocks = plan.doc.pages![0]!.blocks;
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'text', 'bullets', 'table', 'image']);
    // The heading takes the design's colour (V10 last, point 1), so the check is on its words and level.
    expect(blocks[0]).toMatchObject({ type: 'heading', text: 'Quarterly plan', level: 1 });
    expect(blocks[2]).toEqual({ type: 'bullets', items: ['One', 'Two'], native: { instance: 1, orderedItems: [false, false] } });
    expect(blocks[3]).toEqual({ type: 'table', header: ['Item', 'Cost'], rows: [['Desk', '40']] });
    expect(plan.pictures.get('hero')?.type).toBe('png');
    expect(plan.pictures.get('hero')?.width).toBe(1);
  });

  it('leaves out charts, drawings, hidden elements and missing pictures, and says so', () => {
    const design = sample([
      el('chart', 'div', [{ text: 'Sales' }], { chart: { kind: 'bar' } as never }),
      el('svg', 'svg', [], {}),
      el('gone', 'p', [{ text: 'Hidden words' }], { hidden: true }),
      el('miss', 'img', [], { attrs: { src: 'asset:none' } }),
      el('ext', 'img', [], { attrs: { src: 'https://example.com/x.png' } }),
      el('shown', 'p', [{ text: 'Visible' }]),
    ]);
    const plan = wordPlan(design, [design.boards[0]!.id], {});
    // The board is wider than high, so its words carry their size (V10 last, point 2).
    expect(plan.doc.pages![0]!.blocks).toMatchObject([{ type: 'text', text: 'Visible' }]);
    expect(plan.left).toEqual({ charts: 1, drawings: 1, missingPictures: 1, unsupportedPictures: 1 });
    const notes = wordNotes(plan.left).join(' ');
    expect(notes).toContain('1 chart and 1 drawing were left out');
    expect(notes).toContain('1 picture is not in the design');
    expect(notes).toContain('1 picture is not a PNG or JPEG');
  });

  it('writes one page per board, in the order chosen, and gives the design title', () => {
    const design = sample([el('a', 'p', [{ text: 'Board one' }])]);
    const second = { ...design.boards[0]!, id: 'second', name: 'Settings', root: el('r2', 'div', [el('b2', 'p', [{ text: 'Board two' }])]) };
    design.boards.push(second);
    const plan = wordPlan(design, ['second', design.boards[0]!.id], {});
    // A board's name is never printed (V10 last, point 4): no page has a title from its name.
    expect(plan.doc.pages!.map((p) => p.title)).toEqual([undefined, undefined]);
    expect(plan.doc.pages!.map((p) => p.newPage)).toEqual([false, true]);
    expect(plan.doc.title).toBe('Plan <b>&</b>');
  });

  it('chooses the nearest built-in look: a dark board reads as night', () => {
    expect(nearestTheme(sample([], 'rgb(10, 12, 20)').boards[0])).toBe('night');
    expect(nearestTheme(sample([], 'rgb(250, 250, 248)').boards[0])).toBe('plain');
    expect(nearestTheme(sample([]).boards[0])).toBe('plain');
  });

  it('writes a real Word file, a ZIP package, with the words inside it', async () => {
    const design = sample([el('t', 'h1', [{ text: 'Hello Word' }]), el('p', 'p', [{ text: 'Body text here.' }])]);
    const { bytes, notes } = await exportWord(design, [design.boards[0]!.id], {});
    expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    expect(xml).toContain('Hello Word');
    expect(xml).toContain('Body text here.');
    expect(notes[0]).toContain('nearest look');
  });
});
