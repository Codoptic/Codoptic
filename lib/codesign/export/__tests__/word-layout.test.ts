import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord, pictureBox, wordPlan } from '../docx';
const contrastOf = (a: string, b: string) => { const L = (h: string) => { const c = (i: number) => { const v = parseInt(h.slice(1 + i * 2, 3 + i * 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * c(0) + 0.7152 * c(1) + 0.0722 * c(2); }; const [x, y] = [L(a), L(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };

const E_ = (tag: DesignElement['tag'], style: Record<string, string>, children: DesignNode[] = []): DesignElement => ({ id: `t${Math.random().toString(36).slice(2, 8)}`, tag, style, children });
import { readZip } from '../zip';

// A 1 by 1 PNG, as a design stores a picture: its bytes as a data address.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], extra: Partial<DesignElement> = {}): DesignElement => ({ id, tag, style: {}, children, ...extra });

function sample(rootChildren: DesignNode[], boardWidth = 1440) {
  const design = newDesign('0123456789abcdef', 'Plan title', 'screen', 0);
  const board = design.boards[0]!;
  board.name = 'Home';
  board.w = boardWidth;
  board.root.children = rootChildren;
  return design;
}

const xmlOf = async (design: Design, assets: Record<string, string> = {}) => {
  const { bytes } = await exportWord(design, design.boards.map((b) => b.id), assets);
  const files = readZip(bytes);
  const read = (name: string) => files.find((f) => f.name === name)?.bytes.toString('utf8') ?? '';
  return { document: read('word/document.xml'), numbering: read('word/numbering.xml'), headers: files.filter((f) => /word\/header\d*\.xml$/.test(f.name)).map((f) => f.bytes.toString('utf8')) };
};

describe('the design title is written once', () => {
  it('a board with a heading of its own is titled by that heading: no title line, no board name, no header repeat', async () => {
    const design = sample([el('t', 'h1', [{ text: 'Quarterly plan' }]), el('p', 'p', [{ text: 'Body.' }])]);
    const plan = wordPlan(design, [design.boards[0]!.id], {});
    expect(plan.doc.pages![0]!.title).toBeUndefined();
    expect(plan.doc.titleLine).toBe(false);
    const xml = await xmlOf(design);
    expect(xml.document.split('Quarterly plan').length - 1).toBe(1);
    expect(xml.document).not.toContain('Plan title');
    for (const header of xml.headers) expect(header).not.toContain('Plan title');
  });

  it('a board without a heading is titled by the design title, and its name is never printed (V10 last, point 4)', async () => {
    const design = sample([el('p', 'p', [{ text: 'Body.' }])]);
    const plan = wordPlan(design, [design.boards[0]!.id], {});
    expect(plan.doc.pages![0]!.title).toBeUndefined();
    expect(plan.doc.titleLine).toBe(true);
    const xml = await xmlOf(design);
    expect(xml.document.split('Plan title').length - 1).toBe(1);
    expect(xml.document).not.toContain('>Home<');
  });

  it('with several boards, no board takes its name as a title', () => {
    const design = sample([el('a', 'h2', [{ text: 'Own heading' }])]);
    design.boards.push({ ...design.boards[0]!, id: 'second', name: 'Settings', root: el('r2', 'div', [el('b2', 'p', [{ text: 'Words' }])]) });
    const plan = wordPlan(design, [design.boards[0]!.id, 'second'], {});
    expect(plan.doc.pages!.map((p) => p.title)).toEqual([undefined, undefined]);
    expect(plan.doc.titleLine).toBe(false);
  });
});

describe('lists use Word\'s own numbering', () => {
  it('a list after a list gets its own instance, so it starts again at 1', async () => {
    const design = sample([
      el('a', 'ol', [el('a1', 'li', [{ text: 'Alpha' }])]),
      el('b', 'ol', [el('b1', 'li', [{ text: 'Beta' }])]),
    ]);
    const plan = wordPlan(design, [design.boards[0]!.id], {});
    const [first, second] = plan.doc.pages![0]!.blocks as { native?: { instance: number } }[];
    expect(first!.native!.instance).not.toBe(second!.native!.instance);
    const xml = await xmlOf(design);
    const numIds = [...xml.document.matchAll(/<w:numId w:val="(\d+)"\/>/g)].map((m) => m[1]);
    expect(new Set(numIds).size).toBe(2);
    expect(xml.numbering).toContain('w:numFmt w:val="decimal"');
    expect(xml.numbering).toContain('w:numFmt w:val="bullet"');
  });

  it('a numbered list inside a numbered one is one list: its items stay numbered by their own kind, and bullets are bullets', async () => {
    const list = el('ol', 'ol', [
      el('li1', 'li', [{ text: 'First' }]),
      el('li2', 'li', [{ text: 'Second' }, el('ul1', 'ul', [el('n1', 'li', [{ text: 'Detail' }])])]),
      el('li3', 'li', [{ text: 'Third' }]),
    ]);
    const design = sample([list]);
    const plan = wordPlan(design, [design.boards[0]!.id], {});
    const [block] = plan.doc.pages![0]!.blocks as { native: { orderedItems: boolean[] }; levels: number[] }[];
    expect(block!.native.orderedItems).toEqual([true, true, false, true]);
    expect(block!.levels).toEqual([0, 0, 1, 0]);
    const xml = await xmlOf(design);
    // Four paragraphs carry the list: numbered items at level 0, the bulleted one a level in; the bullet is its own list.
    const paras = [...xml.document.matchAll(/<w:numPr><w:ilvl w:val="(\d)"\/><w:numId w:val="(\d+)"\/><\/w:numPr>/g)].map((m) => [m[1], m[2]]);
    expect(paras.map((p) => p[0])).toEqual(['0', '0', '1', '0']);
    expect(paras[0]![1]).toBe(paras[3]![1]);
    expect(paras[2]![1]).not.toBe(paras[0]![1]);
  });
});

describe('a picture takes its share of the board\'s width', () => {
  it('reads the share and the own size from the design', () => {
    expect(pictureBox({ id: 'x', tag: 'img', style: { width: '720px' }, children: [] }, 1440)).toEqual({ share: 0.5, width: 7.5 });
    expect(pictureBox({ id: 'x', tag: 'img', style: { width: '50%' }, children: [] }, 1440)).toEqual({ share: 0.5 });
    expect(pictureBox({ id: 'x', tag: 'img', style: {}, children: [] }, 1440)).toEqual({});
  });

  it('a picture half the board wide is half the text width in the Word file, not its natural width', async () => {
    const extent = async (width: string) => {
      const pic = el('pic', 'img', [], { style: { width }, attrs: { src: 'asset:hero', alt: 'Hero' } });
      const xml = await xmlOf(sample([pic], 1440), { hero: PNG });
      return Number(/<wp:extent cx="(\d+)"/.exec(xml.document)?.[1]);
    };
    // A quarter and a half of the board: a square picture this small is not cut by the page-height limit, so the ratio is exact.
    const quarter = await extent('360px');
    const half = await extent('720px');
    const natural = await extent('1px');
    expect(quarter).toBeGreaterThan(0);
    expect(half / quarter).toBeCloseTo(2, 2);
    // A picture never grows past its own size in the design: one pixel is far narrower than the text width.
    expect(natural).toBeLessThan(quarter);
  });
});

describe('a hidden paragraph follows the browser, which moves a block out of it', () => {
  it('shows the block and the words after it, as the drawn board does, and hides the words before it', () => {
    const para = el('p1', 'p', [{ text: 'HIDDEN_LEAD ' }, el('d1', 'div', [{ text: 'MOVED_BLOCK' }]), { text: ' TAIL_WORDS' }], { hidden: true });
    const design = sample([para, el('p2', 'p', [{ text: 'VISIBLE_P' }])]);
    const plan = wordPlan(design, [design.boards[0]!.id], {});
    const text = JSON.stringify(plan.doc.pages![0]!.blocks);
    expect(text).not.toContain('HIDDEN_LEAD');
    expect(text).toContain('MOVED_BLOCK');
    expect(text).toContain('TAIL_WORDS');
    expect(text).toContain('VISIBLE_P');
  });
});

describe('a design\'s own colour, alignment and weight reach the Word file', () => {
  const blocksOf = (design: Design) => wordPlan(design, [design.boards[0]!.id], {}).doc.pages![0]!.blocks;

  it('takes the alignment and the bold from the ancestors, and the colour from the element', () => {
    const design = sample([E_('p', { 'font-weight': '700', color: 'rgb(170, 180, 200)' }, [{ text: 'Total due' }])]);
    design.boards[0]!.root.style = { 'text-align': 'center', background: 'rgb(12, 16, 28)' } as never;
    const block = blocksOf(design)[0] as { align?: string; bold?: boolean; color?: string };
    expect(block.align).toBe('center');
    expect(block.bold).toBe(true);
    expect(block.color).toBe('#AAB4C8');
  });

  it('replaces a colour that does not read on the page with one that does', () => {
    const design = sample([E_('p', { color: 'rgb(255, 255, 255)' }, [{ text: 'White on yellow' }])]);
    design.boards[0]!.root.style = { background: 'rgb(255, 210, 80)' } as never;
    const block = blocksOf(design)[0] as { color?: string };
    expect(block.color).toBeDefined();
    expect(contrastOf(block.color!, '#FFD250')).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps a box with a height as blank lines, so a form has room to write', () => {
    const design = sample([E_('div', { height: '120px', border: '1px solid rgb(150, 155, 170)' }, [])]);
    const blocks = blocksOf(design);
    expect(blocks.length).toBe(5);
    expect(blocks.every((b) => b.type === 'text' && b.text === '\u00a0')).toBe(true);
  });

  it('reads a long line set large as a paragraph, and a short one as a heading', () => {
    const long = 'Describe a screen, check it on phone and desktop, and export it to Word or SVG in minutes.';
    const design = sample([E_('p', { 'font-size': '20px' }, [{ text: long }]), E_('p', { 'font-size': '30px' }, [{ text: 'Short heading' }])]);  // 1.5 times the 20 px body text of this board (V10 point 1)
    const blocks = blocksOf(design);
    expect(blocks[0]!.type).toBe('text');
    expect(blocks[1]).toMatchObject({ type: 'heading', text: 'Short heading', level: 3 });
  });
});
