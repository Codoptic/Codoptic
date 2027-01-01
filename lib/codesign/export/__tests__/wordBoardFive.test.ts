/** Word from a design, the fifth round (V10 last, points 1 to 5): heading colours, landscape text sizes, side-by-side columns, board names and button words. */
import { describe, expect, it } from 'vitest';
import { SAMPLES } from '@/lib/codesign/samples';
import { buildSample } from '@/lib/codesign/samples/build';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { wordPlan } from '../docx';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}): DesignElement => ({ id, tag, style, children });
const sample = (id: string): Design => buildSample(SAMPLES.find((s) => s.id === id)!).design;
const body = (text = 'A paragraph of ordinary body text that runs on for a while so that it is the most common size on the board.') =>
  el('body', 'p', [{ text }], { 'font-size': '14px' });

function design(width: number, height: number, children: DesignNode[], rootStyle: Record<string, string> = {}): Design {
  const d = newDesign('0123456789abcdef', 'Deck', 'screen', 0);
  const board = d.boards[0]!;
  board.name = 'Slide 3';
  board.w = width;
  board.h = height;
  board.root.children = children;
  board.root.style = { ...board.root.style, ...rootStyle };
  return d;
}

const pageOf = (d: Design, index = 0) => wordPlan(d, [d.boards[index]!.id], {}).doc.pages![0]!;
/** Every block of a page, with the blocks inside rows and columns (a list in a cell is still a block of the page). */
const flat = (blocks: ReturnType<typeof pageOf>['blocks']): ReturnType<typeof pageOf>['blocks'] =>
  blocks.flatMap((b) => (b.type === 'columns' ? [b, ...flat(b.cells.flat()), ...flat((b.rows ?? []).flat(2))] : [b]));
const textOf = (blocks: ReturnType<typeof pageOf>['blocks'], text: string) => blocks.find((b) => (b.type === 'text' || b.type === 'heading') && b.text === text);

describe('a heading takes the colour the design gives it, including one it inherits (point 1)', () => {
  it('a heading under a board whose ink is navy is navy in Word, not the theme accent', () => {
    const d = design(390, 844, [el('h', 'h1', [{ text: 'Three pickups today' }], { 'font-size': '32px' }), body()], { color: '#14213D' });
    expect(textOf(pageOf(d).blocks, 'Three pickups today')).toMatchObject({ type: 'heading', color: '#14213D' });
  });

  it('the deck’s slide 3 heading keeps the dark ink of its design', () => {
    const blocks = pageOf(sample('deck'), 2).blocks;
    expect(blocks.find((b) => b.type === 'heading' && b.text.startsWith('We stop'))).toMatchObject({ color: expect.stringMatching(/^#/) });
  });
});

describe('text on a landscape board is scaled to its page (point 2)', () => {
  it('ordinary words of a slide keep a size in proportion to the board, never below 10 pt', () => {
    const long = 'Pop-up stalls outside the city, and the words that follow them on the same long line of the slide';
    const d = design(1280, 720, [el('l', 'p', [{ text: long }], { 'font-size': '30px' }), el('s', 'p', [{ text: 'A small line of words' }], { 'font-size': '12px' }), body()]);
    const blocks = pageOf(d).blocks;
    const large = textOf(blocks, long);
    const small = textOf(blocks, 'A small line of words');
    expect(large && large.type === 'text' ? large.size : undefined).toBeGreaterThan(12);
    expect(small && small.type === 'text' ? small.size : undefined).toBe(10);
  });

  it('a landscape board that is too tall for its page scales all its words down together', () => {
    const line = (i: number, px: string) => el(`t${i}`, 'p', [{ text: `Line ${i} of a long list of words that does not fit on one slide at all` }], { 'font-size': px });
    const short = design(1280, 720, [line(0, '60px'), line(1, '40px')]);
    const tall = design(1280, 720, [...Array.from({ length: 8 }, (_, i) => line(i + 10, '60px')), line(90, '40px')]);
    const sizeOf = (d: Design, text: string) => {
      const block = flat(pageOf(d).blocks).find((b) => b.type === 'text' && b.text.startsWith(text));
      return block && block.type === 'text' ? block.size : undefined;
    };
    const big = sizeOf(short, 'Line 0');
    const small = sizeOf(tall, 'Line 10');
    expect(big).toBeDefined();
    expect(small).toBeDefined();
    // Smaller on the crowded board, still at least 10 pt, and the two sizes keep their ratio (60 to 40 pixels) on the crowded board.
    expect(small!).toBeLessThan(big!);
    expect(small!).toBeGreaterThanOrEqual(10);
    expect(sizeOf(tall, 'Line 10')! / sizeOf(tall, 'Line 90')!).toBeCloseTo(1.5, 0);
  });

  it('the list on deck slide 3 is scaled from its design size, not left at the page default', () => {
    const blocks = flat(pageOf(sample('deck'), 2).blocks);
    expect(blocks).toContainEqual(expect.objectContaining({ type: 'text', text: 'Pop-up stalls outside the city', size: expect.any(Number) }));
  });
});

describe('two columns that stand side by side in the design stay side by side (point 3)', () => {
  it('“We stop” and “We start” are the two cells of one row on deck slide 3', () => {
    const blocks = pageOf(sample('deck'), 2).blocks;
    const row = blocks.find((b) => b.type === 'columns' && b.cells.length === 2 && b.cells[0]!.some((c) => c.type === 'text' && c.text === 'We stop'));
    expect(row && row.type === 'columns' ? row.cells[1]!.some((c) => c.type === 'text' && c.text === 'We start') : false).toBe(true);
  });
});

describe('a board’s name is never printed (point 4)', () => {
  it('deck slide 4 has no page title and no line that reads “Targets” as a heading', () => {
    const page = pageOf(sample('deck'), 3);
    expect(page.title).toBeUndefined();
    expect(page.blocks.some((b) => (b.type === 'heading' || b.type === 'text') && b.text === 'Targets')).toBe(false);
  });
});

describe('a button’s words keep their own size, and a price is not a heading (point 5)', () => {
  it('“Add to order” and “Order something new” have the same size', () => {
    const blocks = pageOf(sample('app'), 1).blocks;
    const cta = textOf(blocks, 'Add to order');
    expect(cta && cta.type === 'text' ? cta.size : undefined).toBeDefined();
    const other = textOf(pageOf(sample('app'), 0).blocks, 'Order something new');
    expect(other && other.type === 'text' ? other.size : undefined).toBe(cta && cta.type === 'text' ? cta.size : -1);
  });

  it('“$6.50” under the heading is ordinary weight in Word, not bold', () => {
    const blocks = pageOf(sample('app'), 1).blocks;
    const price = textOf(blocks, '$6.50');
    expect(price).toBeDefined();
    // Word's heading style is bold: a line of ordinary weight is written not bold, so the price keeps its weight.
    expect(price && price.type === 'heading' ? price.bold : price && price.type === 'text' ? price.bold : undefined).not.toBe(true);
    if (price?.type === 'heading') expect(price.bold).toBe(false);
  });
});

describe('a phone screen and a poster keep their proportions', () => {
  const sizeOf = (blocks: ReturnType<typeof pageOf>['blocks'], text: string) => {
    // The line of text, not a heading with the same words (its size is its level's style).
    const b = blocks.find((item) => item.type === 'text' && item.text === text);
    return b?.type === 'text' ? b.size : undefined;
  };

  it('a button is as large as the text it matches in the design, on every screen of the app', () => {
    for (const [index, button, line] of [[0, 'Order something new', 'Sourdough, large'], [1, 'Add to order', 'Harbour Lane'], [2, 'Confirm pickup', 'Paid with']] as const) {
      const blocks = flat(pageOf(sample('app'), index).blocks);
      expect(sizeOf(blocks, button), button).toBeGreaterThan(0);
      expect(sizeOf(blocks, button), button).toBe(sizeOf(blocks, line));
    }
  });

  it('a screen is not drawn larger than it is: 16 pixels are 12 points', () => {
    const d = design(390, 844, [el('h', 'h1', [{ text: 'Title' }], { 'font-size': '32px' }), el('b', 'p', [{ text: 'Ordinary words of the screen, most of its text.' }], { 'font-size': '16px' })]);
    const { doc } = wordPlan(d, [d.boards[0]!.id], {});
    const blocks = doc.pages![0]!.blocks;
    // One heading of its level: its size is the level's style.
    expect(Object.values(doc.headingSizes ?? {})).toEqual([24]);
    expect(sizeOf(blocks, 'Ordinary words of the screen, most of its text.')).toBe(12);
  });

  it('the poster’s sentence is larger than its small labels', () => {
    const blocks = flat(pageOf(sample('poster')).blocks);
    expect(sizeOf(blocks, 'Warm loaves, hot coffee and the first bake of the day, in the tram shed.')!).toBeGreaterThan(sizeOf(blocks, 'Entry')!);
  });

  it('a page of ordinary text keeps Word’s own body text', () => {
    const d = design(794, 1123, [el('h', 'h1', [{ text: 'Title' }], { 'font-size': '32px' }), body()]);
    expect(pageOf(d).blocks.filter((b) => b.type === 'text').every((b) => b.type === 'text' && b.size === undefined)).toBe(true);
  });
});
