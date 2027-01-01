/** A table takes the design's own look: header fill and ink, rules, widths and alignment. Never the theme's band it lacks (V10 point 2). */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord, wordPlan } from '../docx';
import { readZip } from '../zip';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}): DesignElement => ({ id, tag, style, children });
const cell = (id: string, text: string, style: Record<string, string> = {}) => el(id, 'td', [{ text }], style);
const th = (id: string, text: string, style: Record<string, string> = {}) => el(id, 'th', [{ text }], style);

function design(table: DesignElement): Design {
  const d = newDesign('0123456789abcdef', 'Prices', 'screen', 0);
  const board = d.boards[0]!;
  board.name = 'Prices';
  board.w = 900;
  board.root.children = [table];
  return d;
}

const tableBlock = (d: Design) => wordPlan(d, [d.boards[0]!.id], {}).doc.pages![0]!.blocks.find((b) => b.type === 'table') as { look?: Record<string, unknown> } | undefined;

describe('a table keeps its own header, rules, widths and alignment', () => {
  it('takes the header fill and ink the design sets', () => {
    const t = el('t', 'table', [el('h', 'tr', [th('a', 'Item', { 'background-color': '#0b3d91', color: '#ffffff' }), th('b', 'Cost', { 'background-color': '#0b3d91', color: '#ffffff' })]), el('r', 'tr', [cell('c', 'Desk'), cell('d', '40')])]);
    expect(tableBlock(design(t))!.look).toMatchObject({ headFill: '#0B3D91', headInk: '#FFFFFF' });
  });

  it('writes no header fill in Word when the design has none, and keeps the rule colour and widths', async () => {
    const t = el('t', 'table', [
      el('h', 'tr', [th('a', 'Item', { width: '200px', 'border-bottom': '1px solid #c0c4cc' }), th('b', 'Cost', { width: '600px', 'border-bottom': '1px solid #c0c4cc' })]),
      el('r', 'tr', [cell('c', 'Desk'), cell('d', '40')]),
    ]);
    const d = design(t);
    expect(tableBlock(d)!.look).toMatchObject({ rule: '#C0C4CC', widths: [200, 600] });
    expect(tableBlock(d)!.look!.headFill).toBeUndefined();
    const { bytes } = await exportWord(d, [d.boards[0]!.id], {});
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    const firstRow = xml.slice(xml.indexOf('<w:tbl>'), xml.indexOf('</w:tr>'));
    expect(firstRow).not.toContain('<w:shd');
    // The widths are one to three: the second column is about three times the first.
    const grid = [...xml.matchAll(/<w:gridCol w:w="(\d+)"/g)].map((m) => Number(m[1]));
    expect(grid).toHaveLength(2);
    expect(grid[1]! / grid[0]!).toBeGreaterThan(2.7);
    expect(grid[1]! / grid[0]!).toBeLessThan(3.3);
  });

  it('aligns a column as the design does', async () => {
    const t = el('t', 'table', [el('h', 'tr', [th('a', 'Item'), th('b', 'Cost', { 'text-align': 'right' })]), el('r', 'tr', [cell('c', 'Desk'), cell('d', 'Forty', { 'text-align': 'right' })])]);
    expect(tableBlock(design(t))!.look).toMatchObject({ align: ['left', 'right'] });
  });

  it('writes a table with no look of its own as before', () => {
    const t = el('t', 'table', [el('h', 'tr', [th('a', 'Item'), th('b', 'Cost')]), el('r', 'tr', [cell('c', 'Desk'), cell('d', '40')])]);
    expect(tableBlock(design(t))!.look).toBeUndefined();
  });
});
