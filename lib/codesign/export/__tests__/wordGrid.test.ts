/** Rows that follow each other are one grid in Word (V10 points 2 and 3): one set of column widths, and a header only when set apart. */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord, wordPlan } from '../docx';
import { readZip } from '../zip';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}): DesignElement => ({ id, tag, style, children });
const text = (t: string): DesignNode => ({ text: t });

function design(children: DesignNode[]): Design {
  const d = newDesign('0123456789abcdef', 'Screen', 'screen', 0);
  const board = d.boards[0]!;
  board.name = 'Screen';
  board.w = 400;
  board.root.children = children;
  return d;
}

const blocksOf = (d: Design) => wordPlan(d, [d.boards[0]!.id], {}).doc.pages![0]!.blocks;
const body = () => el('body', 'p', [text('Ordinary words of the board, long enough to be the most common size on it.')], { 'font-size': '14px' });
const row = (id: string, parts: DesignElement[], style: Record<string, string> = {}) => el(id, 'div', parts, { display: 'flex', ...style });

describe('rows that follow each other are one grid', () => {
  it('rows with the same parts share one set of column widths, so the words after each time start in one column', () => {
    const times = ['07:40', '11:15', '17:30'];
    const words = ['Espresso and a pastry', 'Lunch', 'Dinner for two, with wine'];
    const d = design([
      ...times.map((t, i) => row(`r${i}`, [el(`t${i}`, 'span', [text(t)]), el(`w${i}`, 'span', [text(words[i]!)])])),
      body(),
    ]);
    const cols = blocksOf(d).filter((b) => b.type === 'columns');
    expect(cols).toHaveLength(1);
    const block = cols[0]!;
    expect(block.type === 'columns' && block.rows).toHaveLength(3);
    // The first column is the narrow one (a time), the same for every row, and no row has a rule.
    expect(block.type === 'columns' && block.shares !== undefined && block.shares[0]! < block.shares[1]!).toBe(true);
    expect(block.type === 'columns' && block.rule).toBeUndefined();
  });

  it('a list of facts with no header row is not a table: each cell keeps its own weight, and the last cell is right aligned', () => {
    const rule = { 'border-bottom': '1px solid #CCCCCC', display: 'flex', 'justify-content': 'space-between' };
    const facts = [['Sourdough, large', '$6.50'], ['Rye, small', '$4.00'], ['Croissant', '$3.20']];
    const d = design([
      ...facts.map(([a, b], i) => el(`f${i}`, 'div', [el(`a${i}`, 'span', [text(a!)], { 'font-weight': '700' }), el(`b${i}`, 'span', [text(b!)])], rule)),
      body(),
    ]);
    const blocks = blocksOf(d);
    expect(blocks.some((b) => b.type === 'table')).toBe(false);
    const grid = blocks.find((b) => b.type === 'columns');
    expect(grid && grid.type === 'columns' && grid.rows?.length).toBe(3);
    const first = grid && grid.type === 'columns' ? grid.rows![0]! : [];
    expect(first[0]![0]).toMatchObject({ type: 'text', text: 'Sourdough, large', bold: true });
    expect(first[1]![0]).toMatchObject({ type: 'text', text: '$6.50', align: 'right' });
    expect(grid && grid.type === 'columns' ? grid.rule : undefined).toBe('#CCCCCC');
  });

  it('a first row set apart by its weight is the header of one table', () => {
    const rule = { 'border-bottom': '1px solid #CCCCCC', display: 'flex' };
    const d = design([
      row('h', [el('h1', 'span', [text('Item')], { 'font-weight': '700' }), el('h2', 'span', [text('Price')], { 'font-weight': '700' })], rule),
      row('r1', [el('a1', 'span', [text('Sourdough')]), el('b1', 'span', [text('$6.50')])], rule),
      row('r2', [el('a2', 'span', [text('Rye')]), el('b2', 'span', [text('$4.00')])], rule),
      body(),
    ]);
    const table = blocksOf(d).find((b) => b.type === 'table');
    expect(table).toMatchObject({ type: 'table', header: ['Item', 'Price'], rows: [['Sourdough', '$6.50'], ['Rye', '$4.00']] });
  });

  it('four short parts with widths of their own (a bottom menu) stand side by side', () => {
    const tab = (id: string, word: string) => el(id, 'a', [text(word)], { flex: '1', 'font-size': '12px' });
    const d = design([row('tabs', [tab('t1', 'Today'), tab('t2', 'Menu'), tab('t3', 'Orders'), tab('t4', 'Account')], { 'border-top': '1px solid #999999' }), body()]);
    const cols = blocksOf(d).find((b) => b.type === 'columns');
    expect(cols && cols.type === 'columns' ? cols.cells.map((c) => c[0]) : []).toEqual([
      expect.objectContaining({ text: 'Today' }), expect.objectContaining({ text: 'Menu' }), expect.objectContaining({ text: 'Orders' }), expect.objectContaining({ text: 'Account' }),
    ]);
  });

  it('an outlined button keeps a thin border round its words in Word, with no fill', async () => {
    const button = el('b', 'a', [text('See the menu')], { display: 'inline-block', border: '1px solid #1B2A4A', padding: '8px 16px' });
    const d = design([button, body()]);
    const block = blocksOf(d).find((b) => b.type === 'text' && b.text === 'See the menu');
    expect(block).toMatchObject({ type: 'text', runs: [expect.objectContaining({ outline: '#1B2A4A' })] });
    expect(block && block.type === 'text' ? block.runs?.[0]?.fill : 'x').toBeUndefined();
    const { bytes } = await exportWord(d, [d.boards[0]!.id], {});
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    const run = xml.slice(xml.lastIndexOf('<w:r>', xml.indexOf('See the menu')) >= 0 ? xml.lastIndexOf('<w:r>', xml.indexOf('See the menu')) : 0, xml.indexOf('See the menu'));
    expect(run).toContain('<w:bdr ');
    expect(run).not.toContain('<w:shd ');
  });
});
