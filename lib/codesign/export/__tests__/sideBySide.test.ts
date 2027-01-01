/** Two or three parts side by side become one row of a table with no lines; more parts keep reading order (V10 point 3). */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord, wordPlan } from '../docx';
import { readZip } from '../zip';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}): DesignElement => ({ id, tag, style, children });

function design(children: DesignNode[]): Design {
  const d = newDesign('0123456789abcdef', 'Menu', 'screen', 0);
  const board = d.boards[0]!;
  board.name = 'Menu';
  board.w = 900;
  board.root.children = children;
  return d;
}

const blocksOf = (d: Design) => wordPlan(d, [d.boards[0]!.id], {}).doc.pages![0]!.blocks;

describe('parts side by side become one row of a table', () => {
  it('a flex row of two words becomes a columns block with the widths the design sets', () => {
    const row = el('row', 'div', [el('a', 'span', [{ text: 'Invoice' }], { width: '300px' }), el('b', 'span', [{ text: 'Jamie Tran' }], { width: '600px' })], { display: 'flex' });
    const blocks = blocksOf(design([row]));
    expect(blocks).toEqual([{ type: 'columns', cells: [[{ type: 'text', text: 'Invoice' }], [{ type: 'text', text: 'Jamie Tran' }]], shares: [300, 600] }]);
  });

  it('a column of words is not a row: it keeps reading order', () => {
    const col = el('col', 'div', [el('a', 'span', [{ text: 'One' }]), el('b', 'span', [{ text: 'Two' }])], { display: 'flex', 'flex-direction': 'column' });
    expect(blocksOf(design([col])).some((b) => b.type === 'columns')).toBe(false);
  });

  it('four parts keep reading order', () => {
    const row = el('row', 'div', ['a', 'b', 'c', 'd'].map((id) => el(id, 'span', [{ text: id }])), { display: 'flex' });
    expect(blocksOf(design([row])).some((b) => b.type === 'columns')).toBe(false);
  });

  it('writes the row in Word as a table with no lines', async () => {
    const row = el('row', 'div', [el('a', 'span', [{ text: 'Invoice' }]), el('b', 'span', [{ text: 'Jamie Tran' }])], { display: 'flex' });
    const d = design([row]);
    const { bytes } = await exportWord(d, [d.boards[0]!.id], {});
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    const table = xml.slice(xml.indexOf('<w:tbl>'), xml.indexOf('</w:tbl>'));
    expect(table).toContain('Invoice');
    expect(table).toContain('Jamie Tran');
    expect(table).toContain('w:val="none"');
    expect(table).not.toContain('<w:shd');
  });
});
