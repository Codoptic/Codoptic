/** A board whose background differs from the file's is a shaded block with its own ink; a heading keeps the design's colour (V10 point 5). */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { wordPlan } from '../docx';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}): DesignElement => ({ id, tag, style, children });

function twoBoards(second: DesignNode[], secondStyle: Record<string, string>): Design {
  const d = newDesign('0123456789abcdef', 'Deck', 'screen', 0);
  const first = d.boards[0]!;
  first.name = 'Slide 1';
  first.w = 1200;
  first.root.style = { ...first.root.style, 'background-color': '#F7F4EE', color: '#1B1B1B' };
  first.root.children = [el('t1', 'p', [{ text: 'Cover words for the first slide, set at body size on the board.' }], { 'font-size': '16px' })];
  const copy = JSON.parse(JSON.stringify(first)) as typeof first;
  copy.id = `${first.id}-5`;
  copy.name = 'Slide 5';
  copy.root.style = { ...copy.root.style, ...secondStyle };
  copy.root.children = second;
  d.boards.push(copy);
  return d;
}

describe('a board in its own colour is a shaded block, and headings keep the design colour', () => {
  it('a dark board in a light file is one shaded block with light words and light bullets', () => {
    const d = twoBoards(
      [el('h', 'h2', [{ text: 'Approve the contracts' }], { 'font-size': '30px', color: '#F7F4EE' }), el('l', 'ol', [el('li', 'li', [{ text: 'Sign the first contracts' }])])],
      { 'background-color': '#1B1B1B', color: '#F7F4EE' },
    );
    const pages = wordPlan(d, d.boards.map((b) => b.id), {}).doc.pages!;
    const dark = pages[1]!.blocks;
    expect(dark).toHaveLength(1);
    expect(dark[0]).toMatchObject({ type: 'columns', fill: '#1B1B1B' });
    const inside = dark[0]!.type === 'columns' ? dark[0]!.cells[0]! : [];
    expect(inside.find((b) => b.type === 'heading')).toMatchObject({ type: 'heading', text: 'Approve the contracts', color: '#F7F4EE' });
    expect(inside.find((b) => b.type === 'bullets')).toMatchObject({ type: 'bullets', color: '#F7F4EE' });
  });

  it('a heading takes the design colour even when it equals the board text colour', () => {
    const d = twoBoards([el('h', 'h2', [{ text: 'Plan for the year' }], { 'font-size': '30px', color: '#1B2A4A' })], { 'background-color': '#F7F4EE', color: '#1B2A4A' });
    const blocks = wordPlan(d, d.boards.map((b) => b.id), {}).doc.pages![1]!.blocks;
    expect(blocks.find((b) => b.type === 'heading')).toMatchObject({ type: 'heading', text: 'Plan for the year', color: '#1B2A4A' });
  });

  it('a dark slide drawn as a box that covers the board is shaded in Word, as a board with a dark root is', () => {
    const d = twoBoards(
      [el('cover', 'div', [], { position: 'absolute', left: '0px', top: '0px', width: '1200px', height: '700px', 'background-color': '#1B1B1B' }), el('h', 'h2', [{ text: 'The decision' }], { 'font-size': '30px', color: '#F7F4EE' })],
      { 'background-color': '#F7F4EE', color: '#F7F4EE' },
    );
    d.boards[1]!.h = 700;
    const pages = wordPlan(d, d.boards.map((b) => b.id), {}).doc.pages!;
    expect(pages[1]!.blocks[0]).toMatchObject({ type: 'columns', fill: '#1B1B1B' });
  });
});
