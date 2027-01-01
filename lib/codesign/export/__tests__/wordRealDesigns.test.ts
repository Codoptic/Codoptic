/** Word from real designs, not only made-up fixtures (V10 Word on real designs). Each describe is one point of the brief. */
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

type TextBlock = { type: 'text'; text: string; fill?: string; runs?: Array<{ text: string; href?: string; fill?: string }> };
const blocksOf = (d: Design) => wordPlan(d, [d.boards[0]!.id], {}).doc.pages![0]!.blocks;
const textBlocks = (d: Design) => blocksOf(d).filter((b): b is TextBlock => b.type === 'text');

describe('V10 point 1: a button shades its words only', () => {
  it('an inline link with its own background is a button: the words are shaded, not the line', () => {
    const btn = el('b', 'a', [{ text: 'Book a tasting' }], { display: 'inline-block', 'background-color': '#C6F432', color: '#000000' }, { href: 'https://example.com/book' });
    const [t] = textBlocks(design([btn]));
    expect(t!.fill).toBeUndefined();
    expect(t!.runs?.[0]).toMatchObject({ text: 'Book a tasting', fill: '#C6F432', href: 'https://example.com/book' });
  });

  it('a linked full-width bar is a button too, so it does not shade the whole line', () => {
    const cta = el('c', 'a', [{ text: 'Order something new' }], { display: 'flex', 'justify-content': 'center', 'background-color': '#2563EB', color: '#FFFFFF' }, { href: '#order' });
    const [t] = textBlocks(design([cta]));
    expect(t!.fill).toBeUndefined();
    expect(t!.runs?.[0]).toMatchObject({ fill: '#2563EB' });
  });

  it('a block that fills its row keeps its shading as a paragraph', () => {
    const band = el('band', 'div', [el('t', 'p', [{ text: 'Summer Fest' }], { color: '#FFFFFF' })], { 'background-color': '#0B3D91' });
    const [t] = textBlocks(design([band]));
    expect(t).toMatchObject({ text: 'Summer Fest', fill: '#0B3D91' });
  });

  it('a shaded word keeps a space each side inside its shading in Word', async () => {
    const btn = el('b', 'a', [{ text: 'Book a tasting' }], { display: 'inline-block', 'background-color': '#C6F432' }, { href: 'https://example.com/book' });
    const d = design([btn]);
    const { bytes } = await exportWord(d, [d.boards[0]!.id], {});
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    expect(xml).toContain('\u00a0Book a tasting\u00a0');
  });
});
