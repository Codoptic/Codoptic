/** A heading takes its size on the board, scaled to the page and kept between the body and four times it (V10 point 1). */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord, wordPlan } from '../docx';
import { readZip } from '../zip';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}): DesignElement => ({ id, tag, style, children });

function design(width: number, children: DesignNode[]): Design {
  const d = newDesign('0123456789abcdef', 'Invoice', 'screen', 0);
  const board = d.boards[0]!;
  board.name = 'Invoice';
  board.w = width;
  board.root.children = children;
  return d;
}

const headings = (d: Design) => wordPlan(d, [d.boards[0]!.id], {}).doc.pages![0]!.blocks.filter((b) => b.type === 'heading');

describe('heading sizes follow the board', () => {
  it('scales a large heading from the board width to the text width, into the level style when it is the only size', () => {
    const d = design(1200, [el('t', 'div', [{ text: 'Invoice' }], { 'font-size': '64px' })]);
    const doc = wordPlan(d, [d.boards[0]!.id], {}).doc;
    // 64 px on a 1200 px board is about 5% of the text width: between the body and four times it.
    const size = doc.headingSizes?.[1];
    expect(size).toBeGreaterThanOrEqual(16);
    expect(size).toBeLessThanOrEqual(64);
    expect(doc.pages![0]!.blocks[0]).toMatchObject({ type: 'heading', text: 'Invoice', level: 1 });
  });

  it('never goes below the body size, nor above four times it', () => {
    // 24 px on a 4000 px board (wider than high, so a landscape page) is far below the body: its least size is the page's 10 pt (V10 last, point 2).
    const wide = design(4000, [el('s', 'div', [{ text: 'Invoice' }], { 'font-size': '24px' })]);
    expect(wide.boards[0]!.root.children.length).toBe(1);
    expect(wordPlan(wide, [wide.boards[0]!.id], {}).doc.headingSizes?.[3]).toBe(10);
    // 400 px on a 200 px board is far above four times the body: it stays at 64 pt.
    const narrow = design(200, [el('h', 'div', [{ text: 'Poster' }], { 'font-size': '400px' })]);
    expect(wordPlan(narrow, [narrow.boards[0]!.id], {}).doc.headingSizes?.[1]).toBe(64);
  });

  it('writes one style size for a level when its headings agree, and keeps each size on its run when they do not', () => {
    const agree = design(1200, [el('a', 'div', [{ text: 'One' }], { 'font-size': '64px' }), el('b', 'div', [{ text: 'Two' }], { 'font-size': '64px' })]);
    const agreeDoc = wordPlan(agree, [agree.boards[0]!.id], {}).doc;
    expect(agreeDoc.headingSizes?.[1]).toBeGreaterThan(0);
    expect(agreeDoc.pages![0]!.blocks.every((b) => b.type !== 'heading' || b.size === undefined)).toBe(true);

    // The board's ordinary text is a paragraph of body size: both large lines are judged against it (V10 point 1).
    const differ = design(1200, [el('a', 'div', [{ text: 'One' }], { 'font-size': '64px' }), el('b', 'div', [{ text: 'Two' }], { 'font-size': '40px' }), el('p', 'p', [{ text: 'A paragraph of ordinary body text, set at the size most words on the board have.' }], { 'font-size': '14px' })]);
    const differDoc = wordPlan(differ, [differ.boards[0]!.id], {}).doc;
    expect(differDoc.headingSizes?.[1]).toBeUndefined();
    const sizes = differDoc.pages![0]!.blocks.map((b) => (b.type === 'heading' ? b.size : undefined));
    expect(sizes[0]).not.toBe(sizes[1]);
  });

  it('puts the style size in the Word file, so a person can change the one heading style', async () => {
    const d = design(1200, [el('t', 'div', [{ text: 'Invoice' }], { 'font-size': '64px' })]);
    const { bytes } = await exportWord(d, [d.boards[0]!.id], {});
    const styles = readZip(bytes).find((f) => f.name === 'word/styles.xml')?.bytes.toString('utf8') ?? '';
    const h1 = /w:styleId="Heading1"[\s\S]*?<\/w:style>/.exec(styles)?.[0] ?? '';
    const sz = /<w:sz w:val="(\d+)"/.exec(h1);
    expect(sz).not.toBeNull();
    // Half points: at least the body (16 pt = 32) and at most four times it (128).
    expect(Number(sz![1])).toBeGreaterThanOrEqual(32);
    expect(Number(sz![1])).toBeLessThanOrEqual(128);
  });
});
