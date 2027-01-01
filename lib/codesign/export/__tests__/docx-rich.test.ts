import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord, wordPlan } from '../docx';
import { resolveColour, fontOf } from '../docxLook';
import { readZip } from '../zip';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], extra: Partial<DesignElement> = {}): DesignElement => ({ id, tag, style: {}, children, ...extra });

function sample(rootChildren: DesignNode[], rootStyle: Record<string, string> = {}) {
  const design = newDesign('0123456789abcdef', 'Rich <b>&</b>', 'screen', 0);
  const board = design.boards[0]!;
  board.name = 'Home';
  board.root.children = rootChildren;
  Object.assign(board.root.style, rootStyle);
  return design;
}

const plainBlocks = (design: Design) => wordPlan(design, [design.boards[0]!.id], {}).doc.pages![0]!.blocks;

describe('a table keeps its rows in a head and body', () => {
  it('reads the rows of a table with thead and tbody', () => {
    const table = el('tb', 'table', [
      el('th1', 'thead', [el('hr', 'tr', [el('h1c', 'th', [{ text: 'Item' }]), el('h2c', 'th', [{ text: 'Cost' }])])]),
      el('tb1', 'tbody', [el('br1', 'tr', [el('a1', 'td', [{ text: 'Desk' }]), el('a2', 'td', [{ text: '40' }])])]),
    ]);
    const blocks = plainBlocks(sample([table]));
    expect(blocks).toEqual([{ type: 'table', header: ['Item', 'Cost'], rows: [['Desk', '40']] }]);
  });
});

describe('lists keep their numbers and their nesting', () => {
  it('writes a numbered list as numbered, and a nested list one level in', () => {
    const list = el('ol', 'ol', [
      el('li1', 'li', [{ text: 'First' }]),
      el('li2', 'li', [{ text: 'Second' }, el('ul1', 'ul', [el('n1', 'li', [{ text: 'Detail' }])])]),
    ]);
    const blocks = plainBlocks(sample([list]));
    // Word's own numbering: one list. The two numbered items count on; the nested bullet is a level in and stays a bullet.
    expect(blocks).toEqual([{ type: 'bullets', items: ['First', 'Second', 'Detail'], levels: [0, 0, 1], native: { instance: 1, orderedItems: [true, true, false] } }]);
  });

  it('keeps a plain bulleted list exactly as before', () => {
    const list = el('ul', 'ul', [el('x', 'li', [{ text: 'One' }]), el('y', 'li', [{ text: 'Two' }])]);
    expect(plainBlocks(sample([list]))).toEqual([{ type: 'bullets', items: ['One', 'Two'], native: { instance: 1, orderedItems: [false, false] } }]);
  });
});

describe('text keeps its bold, slant, code and links', () => {
  it('writes a paragraph as runs, with the link as a link', () => {
    const para = el('p', 'p', [
      { text: 'Read the ' },
      el('b', 'strong', [{ text: 'quarterly' }]),
      { text: ' note, ' },
      el('a', 'a', [{ text: 'here' }], { attrs: { href: 'https://example.com/plan' } }),
      { text: ' and ' },
      el('c', 'code', [{ text: 'npm test' }]),
      { text: '.' },
    ]);
    const blocks = plainBlocks(sample([para]));
    expect(blocks).toMatchObject([
      {
        type: 'text',
        text: 'Read the quarterly note, here and npm test.',
        runs: [
          { text: 'Read the ' },
          { text: 'quarterly', bold: true },
          { text: ' note, ' },
          { text: 'here', href: 'https://example.com/plan' },
          { text: ' and ' },
          { text: 'npm test', code: true },
          { text: '.' },
        ],
      },
    ]);
  });

  it('writes a link as a real Word hyperlink in the file', async () => {
    const para = el('p', 'p', [el('a', 'a', [{ text: 'Open the plan' }], { attrs: { href: 'https://example.com/plan' } })]);
    const design = sample([para]);
    const { bytes } = await exportWord(design, [design.boards[0]!.id], {});
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    expect(xml).toContain('<w:hyperlink');
    expect(xml).toContain('Open the plan');
  });
});

describe('a large line of text is a heading', () => {
  it('reads a line set at 40 pixels as a first-level heading', () => {
    const big = el('big', 'div', [{ text: 'Launch plan' }], { style: { 'font-size': '40px' } });
    // The heading takes the design's colour, and its words are not bold in the design, so Word's heading bold is turned off (V10 last, points 1 and 5).
    expect(plainBlocks(sample([big]))).toMatchObject([{ type: 'heading', text: 'Launch plan', level: 1 }]);
  });
});

describe('boards with boxes placed by hand are read by place', () => {
  it('writes the box higher on the page first, whatever its place in the list', () => {
    const lower = el('low', 'p', [{ text: 'Lower box' }], { style: { position: 'absolute', left: '10px', top: '200px', height: '30px' } });
    const upper = el('up', 'p', [{ text: 'Upper box' }], { style: { position: 'absolute', left: '10px', top: '20px', height: '30px' } });
    const blocks = plainBlocks(sample([lower, upper]));
    expect(blocks.map((b) => (b.type === 'text' ? b.text : ''))).toEqual(['Upper box', 'Lower box']);
  });
});

describe('the design sets the Word look where Word has the fonts and colours', () => {
  it('uses the design page, ink and font, and paints the page', async () => {
    const design = sample([el('t', 'p', [{ text: 'Dark words' }])], { 'background-color': '#0E1419', color: '#E6EDF3', 'font-family': '"Georgia", serif' });
    const plan = wordPlan(design, [design.boards[0]!.id], {});
    expect(plan.doc.customTheme?.colors.page).toBe('#0E1419');
    expect(plan.doc.customTheme?.colors.ink).toBe('#E6EDF3');
    expect(plan.doc.customTheme?.fonts.body).toBe('Georgia');
    const { bytes, notes } = await exportWord(design, [design.boards[0]!.id], {});
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    expect(xml).toContain('<w:background');
    expect(xml).toContain('0E1419');
    expect(notes[0]).toContain('nearest look');
  });

  // V10 point 5: the design's own font name is written, and the note says a reader without it sees a substitute.
  it('names a font Word does not have, keeps its name, and notes the substitute', () => {
    const design = sample([el('t', 'p', [{ text: 'Words' }])], { 'font-family': 'Inter, sans-serif', color: '#111111' });
    const plan = wordPlan(design, [design.boards[0]!.id], {});
    expect(plan.look.substituted.join(' ')).toContain('Inter');
    expect(plan.look.substituted.join(' ')).toContain('substitute');
    expect(plan.doc.customTheme?.fonts.body).toBe('Inter');
  });

  it('follows a font token through the design to its face, and names nothing when the face is an Office font', () => {
    const design = sample([el('t', 'p', [{ text: 'Token words' }])], { 'font-family': 'var(--font-sans)' });
    design.tokens = [...design.tokens.filter((t) => t.name !== 'font-sans'), { name: 'font-sans', value: 'Georgia, serif', kind: 'font' }];
    const plan = wordPlan(design, [design.boards[0]!.id], {});
    expect(plan.doc.customTheme?.fonts.body).toBe('Georgia');
    expect(plan.look.substituted).toEqual([]);
  });

  it('resolves a token through the design to a plain colour', () => {
    const tokens: Design['tokens'] = [{ name: 'colour-paper', value: 'oklch(1 0 0)', kind: 'colour' }];
    expect(resolveColour('var(--colour-paper)', tokens)).toBe('#FFFFFF');
    expect(resolveColour('#0e1419')).toBe('#0E1419');
    expect(resolveColour('rgb(10, 20, 30)')).toBe('#0A141E');
    expect(resolveColour('hsl(0 100% 50%)')).toBe('#FF0000');
    expect(resolveColour('oklch(0 0 0)')).toBe('#000000');
    expect(resolveColour('navy')).toBe('#000080');
    expect(resolveColour('var(--missing)', tokens)).toBeUndefined();
    expect(fontOf('"Georgia", serif')).toEqual({ face: 'Georgia' });
  });
});

describe('hidden list items, cells and rows stay out of the file', () => {
  it('leaves a hidden list item out and keeps its visible sibling', () => {
    const list = el('l1', 'ul', [el('li1', 'li', [{ text: 'Kept item' }]), el('li2', 'li', [{ text: 'Hidden item' }], { hidden: true })]);
    const json = JSON.stringify(plainBlocks(sample([list])));
    expect(json).toContain('Kept item');
    expect(json).not.toContain('Hidden item');
  });

  it('leaves a hidden cell and a hidden row out of a table', () => {
    const table = el('t1', 'table', [
      el('tb', 'tbody', [
        el('r1', 'tr', [el('c1', 'td', [{ text: 'Kept cell' }]), el('c2', 'td', [{ text: 'Hidden cell' }], { hidden: true })]),
        el('r2', 'tr', [el('c3', 'td', [{ text: 'Hidden row' }])], { hidden: true }),
      ]),
    ]);
    const json = JSON.stringify(plainBlocks(sample([table])));
    expect(json).toContain('Kept cell');
    expect(json).not.toContain('Hidden cell');
    expect(json).not.toContain('Hidden row');
  });

  it('keeps words written straight inside a list, outside any item', () => {
    const list = el('l2', 'ul', [{ text: 'Loose words' }, el('li3', 'li', [{ text: 'An item' }])]);
    const json = JSON.stringify(plainBlocks(sample([list])));
    expect(json).toContain('Loose words');
    expect(json).toContain('An item');
  });
});

describe('a picture keeps its description', () => {
  it('writes the picture description as the alt text in the file', async () => {
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const design = sample([el('pic', 'img', [], { attrs: { src: 'asset:pic', alt: 'Sea view from the deck' } })]);
    const { bytes } = await exportWord(design, [design.boards[0]!.id], { pic: PNG });
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    expect(xml).toContain('descr="Sea view from the deck"');
  });
});
