/**
 * Word follows what is drawn (V10 real designs, points 2 to 5): reading order by the drawn row, a row of ruled rows as one table
 * with the design's rules and padding, a design's own footer with its page number as Word's field, and side-by-side groups.
 */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord, wordPlan } from '../docx';
import { readZip } from '../zip';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}, attrs?: Record<string, string>): DesignElement => ({ id, tag, style, children, ...(attrs ? { attrs } : {}) });

function design(children: DesignNode[], boardWidth = 900): Design {
  const d = newDesign('0123456789abcdef', 'Real', 'screen', 0);
  const board = d.boards[0]!;
  board.name = 'Real';
  board.w = boardWidth;
  board.root.style['background-color'] = '#FFFFFF';
  board.root.children = children;
  return d;
}

const blocksOf = (d: Design) => wordPlan(d, [d.boards[0]!.id], {}).doc.pages![0]!.blocks;
const texts = (blocks: ReturnType<typeof blocksOf>) => blocks.map((b) => ('text' in b ? b.text : b.type));

describe('V10 point 2: reading order follows what is drawn', () => {
  it('a reversed row is read in the order it is drawn, left to right', () => {
    const row = el('row', 'div', [el('a', 'span', [{ text: 'Menu' }]), el('b', 'span', [{ text: 'Book' }])], { display: 'flex', 'flex-direction': 'row-reverse' });
    const [cols] = blocksOf(design([row]));
    expect(cols).toMatchObject({ type: 'columns' });
    expect((cols as { cells: Array<Array<{ text: string }>> }).cells.map((c) => c[0]!.text)).toEqual(['Book', 'Menu']);
  });

  it('a row with an order on its parts is read by that order', () => {
    const col = el('col', 'div', [el('a', 'p', [{ text: 'Later line' }], { order: '2' }), el('b', 'p', [{ text: 'First line' }], { order: '1' })], { display: 'flex', 'flex-direction': 'column' });
    expect(texts(blocksOf(design([col])))).toEqual(['First line', 'Later line']);
  });
});

describe('V10 point 3: ruled rows are one table with the design\'s rules and padding', () => {
  const row = (id: string, a: string, b: string, c: string, bold = false) =>
    el(id, 'div', [el(`${id}a`, 'span', [{ text: a }], { flex: '2' }), el(`${id}b`, 'span', [{ text: b }], { flex: '1', 'text-align': 'right' }), el(`${id}c`, 'span', [{ text: c }], { flex: '1', 'text-align': 'right' })], { display: 'flex', padding: '8px 0', 'border-bottom': '1px solid #888888', ...(bold ? { 'font-weight': '700' } : {}) });

  it('consecutive ruled rows become one table: header, body and the design\'s row padding and rules', () => {
    const table = el('tbl', 'div', [row('th', 'Measure', 'Q3 2026', 'Q4 2026', true), row('r1', 'Revenue, $k', '412', '488'), row('r2', 'Gross margin', '57.4%', '59.1%')]);
    const [t] = blocksOf(design([table]));
    expect(t).toMatchObject({ type: 'table', header: ['Measure', 'Q3 2026', 'Q4 2026'], rows: [['Revenue, $k', '412', '488'], ['Gross margin', '57.4%', '59.1%']], look: { rowRules: true, rowPad: 8, rule: '#888888', widths: [2, 1, 1], align: ['left', 'right', 'right'] } });
  });

  it('writes the rows in Word with the design\'s padding and a rule under each row', async () => {
    const d = design([el('tbl', 'div', [row('th', 'Measure', 'Q3 2026', 'Q4 2026', true), row('r1', 'Revenue, $k', '412', '488')])]);
    const { bytes } = await exportWord(d, [d.boards[0]!.id], {});
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    const table = xml.slice(xml.indexOf('<w:tbl>'), xml.indexOf('</w:tbl>'));
    expect(table).toContain('<w:insideH w:val="single"');
    expect(table).toContain('<w:top w:type="dxa" w:w="120"/>');
    expect(table).toContain('<w:bottom w:type="dxa" w:w="120"/>');
  });
});

describe('V10 point 4: a design\'s own footer with its page number is the Word footer, once', () => {
  const foot = el('foot', 'div', [el('f1', 'span', [{ text: 'Tidewater Studio, internal' }]), el('f2', 'span', [{ text: 'Page 1 of 1' }])], { display: 'flex', 'justify-content': 'space-between', 'border-top': '1px solid #333333' });

  it('the footer leaves the body, and its words and page number go to the footer', () => {
    const d = design([el('body', 'p', [{ text: 'The decision.' }]), foot]);
    const plan = wordPlan(d, [d.boards[0]!.id], {});
    expect(plan.doc.footer).toEqual({ left: 'Tidewater Studio, internal', page: 'page-of', rule: '#333333' });
    expect(texts(plan.doc.pages![0]!.blocks).join(' ')).not.toContain('Page 1 of 1');
  });

  it('Word writes the page number as a real page field, once', async () => {
    const d = design([el('body', 'p', [{ text: 'The decision.' }]), foot]);
    const { bytes } = await exportWord(d, [d.boards[0]!.id], {});
    const footer = readZip(bytes).find((f) => /word\/footer\d*\.xml$/.test(f.name))?.bytes.toString('utf8') ?? '';
    expect(footer).toContain('Tidewater Studio, internal');
    expect(footer).toContain('PAGE');
    expect(footer).toContain('NUMPAGES');
    const body = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    expect(body).not.toContain('Page 1 of 1');
  });
});

describe('V10 point 5: two to three short blocks side by side become one row of a table', () => {
  const stat = (id: string, n: string, label: string) => el(id, 'div', [el(`${id}n`, 'p', [{ text: n }]), el(`${id}l`, 'p', [{ text: label }])], { flex: '1 1 200px' });

  it('three figures in a row (a number over its words) are three cells', () => {
    const row = el('stats', 'div', [stat('s1', '3', 'shops, two in the city and one at the market'), stat('s2', '4 days', 'how long a loaf keeps in its paper bag'), stat('s3', '10 min', 'from order to pickup at any shop')], { display: 'flex', 'flex-wrap': 'wrap' });
    const [cols] = blocksOf(design([row], 1280));
    expect(cols).toMatchObject({ type: 'columns' });
    expect((cols as { cells: unknown[][] }).cells).toHaveLength(3);
  });

  it('a long block beside a column of two cards keeps its share of the row', () => {
    const big = el('big', 'div', [el('bh', 'h2', [{ text: 'We bake at night so the morning is quiet.' }]), el('bp', 'p', [{ text: 'Starters are fed at ten, shaped at four and baked before six.' }])], { flex: '1.3 1 380px' });
    const side = el('side', 'div', [el('f1', 'div', [el('f1k', 'p', [{ text: 'Wholesale' }]), el('f1t', 'p', [{ text: 'Weekly drops for cafés.' }])]), el('f2', 'div', [el('f2k', 'p', [{ text: 'Events' }]), el('f2t', 'p', [{ text: 'Markets and weddings.' }])])], { flex: '1 1 280px' });
    const [cols] = blocksOf(design([el('feat', 'div', [big, side], { display: 'flex', 'flex-wrap': 'wrap' })], 1280));
    expect(cols).toMatchObject({ type: 'columns', shares: [1.3, 1] });
    const cells = (cols as { cells: Array<Array<{ type: string }>> }).cells;
    expect(cells[1]!.filter((b) => b.type === 'text')).toHaveLength(4);
  });

  it('a card of a time and its words on a phone-width board is one row', () => {
    const card = el('card', 'div', [el('t', 'div', [el('ta', 'p', [{ text: '07:40' }])]), el('w', 'div', [el('wn', 'p', [{ text: 'Sourdough, large' }]), el('wm', 'p', [{ text: 'Harbour Lane shop' }])])], { display: 'flex', border: '1px solid #888888' });
    const [cols] = blocksOf(design([card], 390));
    expect(cols).toMatchObject({ type: 'columns' });
  });

  it('parts narrower than about 25 characters with long text keep reading order', () => {
    const row = el('row', 'div', [el('a', 'p', [{ text: 'A long line of words that would break many times over' }]), el('b', 'p', [{ text: 'Another long line of words that would wrap' }])], { display: 'flex' });
    expect(blocksOf(design([row], 390)).some((b) => b.type === 'columns')).toBe(false);
  });
});
