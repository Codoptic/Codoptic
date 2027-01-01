/** A design's pictures of layout: shapes with no words stay out, a band is a shaded block, and boxes placed side by side are one row (V10 point 4). */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { wordNotes, wordPlan } from '../docx';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}): DesignElement => ({ id, tag, style, children });
const text = (t: string): DesignNode => ({ text: t });

function design(children: DesignNode[], width = 1200): Design {
  const d = newDesign('0123456789abcdef', 'Poster', 'screen', 0);
  const board = d.boards[0]!;
  board.name = 'Poster';
  board.w = width;
  board.root.children = children;
  return d;
}

const plan = (d: Design) => wordPlan(d, [d.boards[0]!.id], {});

describe('a poster from a design is one page of its words', () => {
  it('a coloured shape with no words is left out, and writes no blank lines above the words', () => {
    const d = design([
      el('block', 'div', [], { position: 'absolute', left: '0px', top: '0px', width: '1200px', height: '760px', 'background-color': '#E64A4A' }),
      el('kick', 'p', [text('Night market')], { position: 'absolute', left: '72px', top: '72px', 'font-size': '28px' }),
    ]);
    const { doc, left } = plan(d);
    const blocks = doc.pages![0]!.blocks;
    expect(blocks.some((b) => b.type === 'text' && b.text.trim() === '')).toBe(false);
    expect(blocks[0]).toMatchObject({ text: 'Night market' });
    expect(left.shapes).toBe(1);
    expect(wordNotes(left).some((n) => /shape with no words/.test(n))).toBe(true);
  });

  it('a box with a border and a height keeps its room as blank lines (a field to write in)', () => {
    const d = design([el('field', 'div', [], { height: '120px', border: '1px solid #999999' }), el('label', 'p', [text('Notes')])]);
    const blocks = plan(d).doc.pages![0]!.blocks;
    expect(blocks.filter((b) => b.type === 'text' && b.text === '\u00a0').length).toBeGreaterThan(0);
  });

  it('a band with its own background is a shaded block across the width, with its words not shaded again', () => {
    const d = design([
      el('bar', 'div', [el('bart', 'p', [text('tidewater.example/order')], { color: '#FFFFFF', 'font-weight': '700' }), el('barb', 'p', [text('Sign in to order')], { color: '#FFFFFF' })], { position: 'absolute', left: '0px', top: '1580px', width: '1200px', height: '120px', 'background-color': '#111111' }),
      el('body', 'p', [text('Ordinary words of the board for the size check.')], { 'font-size': '14px' }),
    ]);
    const blocks = plan(d).doc.pages![0]!.blocks;
    const band = blocks.find((b) => b.type === 'columns');
    expect(band).toMatchObject({ type: 'columns', fill: '#111111' });
    const inside = band && band.type === 'columns' ? band.cells[0]![0] : undefined;
    expect(inside).toMatchObject({ type: 'text', text: 'tidewater.example/order', color: '#FFFFFF', bold: true });
    expect(inside && inside.type === 'text' ? inside.fill : undefined).toBeUndefined();
  });

  it('a number and its words placed side by side on one line are one row, with the number in a narrow column', () => {
    const d = design([
      el('date', 'div', [
        el('num', 'p', [text('14')], { position: 'absolute', left: '0px', top: '28px', height: '180px', 'font-size': '150px' }),
        el('words', 'p', [text('Saturday 14 March, from 8pm until the last loaf sells out.')], { position: 'absolute', left: '400px', top: '56px', width: '650px', 'font-size': '40px' }),
      ], { position: 'absolute', left: '72px', top: '1000px', width: '1056px', height: '260px' }),
      el('body', 'p', [text('Ordinary words of the board for the size check.')], { 'font-size': '14px' }),
    ]);
    const blocks = plan(d).doc.pages![0]!.blocks;
    const row = blocks.find((b) => b.type === 'columns');
    expect(row).toMatchObject({ type: 'columns', shares: [400, 650] });
    expect(row && row.type === 'columns' ? row.cells[0]![0] : undefined).toMatchObject({ text: '14' });
  });
});
