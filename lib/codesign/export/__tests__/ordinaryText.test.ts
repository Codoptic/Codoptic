/** A line is a heading only when it is large for its board (V10 point 1): a list of one size is text, and text keeps its own size. */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { wordPlan } from '../docx';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}): DesignElement => ({ id, tag, style, children });

function design(width: number, children: DesignNode[]): Design {
  const d = newDesign('0123456789abcdef', 'Deck', 'screen', 0);
  const board = d.boards[0]!;
  board.name = 'Slide 3';
  board.w = width;
  board.root.children = children;
  return d;
}

const blocksOf = (d: Design) => wordPlan(d, [d.boards[0]!.id], {}).doc.pages![0]!.blocks;
const body = (text = 'A paragraph of ordinary body text that runs on for a while so that it is the most common size on the board.') =>
  el('body', 'p', [{ text }], { 'font-size': '14px' });

describe('ordinary words are not headings', () => {
  it('a list of lines set at one size is text, while the large line above it is the heading', () => {
    const lines = ['Pop-up stalls outside the city', 'Custom cakes under two weeks out', 'Weekend delivery to offices', 'Wholesale contracts of twelve months', 'One production kitchen for all shops'];
    const d = design(1200, [
      el('h', 'div', [{ text: 'We stop three things so we can do two well' }], { 'font-size': '40px' }),
      ...lines.map((t, i) => el(`l${i}`, 'div', [{ text: t }], { 'font-size': '20px', 'font-weight': '700' })),
      body(),
    ]);
    const blocks = blocksOf(d);
    expect(blocks.filter((b) => b.type === 'heading').map((b) => (b.type === 'heading' ? b.text : ''))).toEqual(['We stop three things so we can do two well']);
    for (const t of lines) expect(blocks).toContainEqual(expect.objectContaining({ type: 'text', text: t, bold: true }));
  });

  it('a single line only a little larger than the ordinary text is text, not a heading', () => {
    // 20 px is a heading size on its own, but 1.25 times the 16 px body text of this board: it is text.
    const d = design(1200, [el('d', 'div', [{ text: 'Saturday 14 March' }], { 'font-size': '20px' }), el('b', 'p', [{ text: 'A paragraph of ordinary body text that runs on for a while so that it is the most common size on the board.' }], { 'font-size': '16px' })]);
    expect(blocksOf(d).some((b) => b.type === 'heading')).toBe(false);
    expect(blocksOf(d)).toContainEqual(expect.objectContaining({ type: 'text', text: 'Saturday 14 March' }));
  });

  it('a real heading tag stays a heading at the ordinary size, and a large single line is still a heading', () => {
    const d = design(1200, [el('h', 'h2', [{ text: 'Where' }], { 'font-size': '14px' }), el('big', 'div', [{ text: 'Night market' }], { 'font-size': '64px' }), body()]);
    const headings = blocksOf(d).filter((b) => b.type === 'heading');
    expect(headings.map((b) => (b.type === 'heading' ? b.text : ''))).toEqual(['Where', 'Night market']);
  });

  it('a large line that is not a heading keeps its own size in Word, and its own weight', () => {
    const quote = el('q', 'div', [{ text: 'The first bakery I have used that actually arrives on time and is warm.' }], { 'font-size': '26px', 'font-weight': '700' });
    const d = design(1200, [quote, body()]);
    const block = blocksOf(d).find((b) => b.type === 'text' && b.text.startsWith('The first bakery'));
    expect(block).toMatchObject({ type: 'text', bold: true });
    // 26 px on a 1200 px board is about 2 percent of the text width, so the size is kept at the body size and above it, never below.
    expect(block && block.type === 'text' ? block.size : undefined).toBeGreaterThanOrEqual(12);
  });
});
