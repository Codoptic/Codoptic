/** A block with its own background keeps it in Word, with its own ink; a button is a shaded word with its link (V10 point 4). */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord, wordPlan } from '../docx';
import { readZip } from '../zip';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}, attrs?: Record<string, string>): DesignElement => ({ id, tag, style, children, ...(attrs ? { attrs } : {}) });

function design(children: DesignNode[]): Design {
  const d = newDesign('0123456789abcdef', 'Band', 'screen', 0);
  const board = d.boards[0]!;
  board.name = 'Band';
  board.w = 900;
  board.root.style['background-color'] = '#FFFFFF';
  board.root.children = children;
  return d;
}

const textBlocks = (d: Design) => wordPlan(d, [d.boards[0]!.id], {}).doc.pages![0]!.blocks.filter((b) => b.type === 'text') as Array<{ text: string; fill?: string; color?: string; runs?: Array<{ text: string; href?: string }> }>;

describe('a band keeps its background and its own ink', () => {
  it('a block with its own background keeps it on its words, with its ink', () => {
    const band = el('band', 'div', [el('t', 'p', [{ text: 'Summer Fest' }], { color: '#FFFFFF' })], { 'background-color': '#0B3D91' });
    const [t] = textBlocks(design([band]));
    expect(t).toMatchObject({ text: 'Summer Fest', fill: '#0B3D91', color: '#FFFFFF' });
  });

  it('a transparent block shows no shading, and the board itself is not copied onto its words', () => {
    const plain = el('p1', 'p', [{ text: 'Plain words' }], { 'background-color': 'transparent' });
    const [t] = textBlocks(design([plain]));
    expect(t!.fill).toBeUndefined();
  });

  it('reads dark ink on a dark band with a readable colour', () => {
    const band = el('band', 'div', [el('t', 'p', [{ text: 'Dark on dark' }], { color: '#222222' })], { 'background-color': '#111111' });
    const [t] = textBlocks(design([band]));
    expect(t!.fill).toBe('#111111');
    expect(t!.color).not.toBe('#222222');
  });

  it('writes the band as Word paragraph shading', async () => {
    const band = el('band', 'div', [el('t', 'p', [{ text: 'Summer Fest' }], { color: '#FFFFFF' })], { 'background-color': '#0B3D91' });
    const d = design([band]);
    const { bytes } = await exportWord(d, [d.boards[0]!.id], {});
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    const para = xml.slice(xml.lastIndexOf('<w:p>', xml.indexOf('Summer Fest')) >= 0 ? xml.lastIndexOf('<w:p>', xml.indexOf('Summer Fest')) : 0, xml.indexOf('Summer Fest'));
    expect(para).toContain('w:fill="0B3D91"');
  });
});

describe('a button is a shaded word with its link', () => {
  it('keeps the link on the word and the button background as its shading', () => {
    const button = el('b', 'button', [{ text: 'Book now' }], { 'background-color': '#0B3D91', color: '#FFFFFF' }, { href: 'https://example.com/book' });
    const [t] = textBlocks(design([button]));
    expect(t).toMatchObject({ text: 'Book now', color: '#FFFFFF' });
    expect(t!.fill).toBeUndefined();
    expect(t!.runs?.[0]).toMatchObject({ href: 'https://example.com/book', fill: '#0B3D91' });
  });
});

describe('a button keeps its ink in Word, not the link colour', () => {
  it('writes the linked words in the button ink, on the button fill', async () => {
    const button = el('b', 'button', [{ text: 'Book now' }], { 'background-color': '#0B3D91', color: '#FFFFFF' }, { href: 'https://example.com/book' });
    const d = design([button]);
    const { bytes } = await exportWord(d, [d.boards[0]!.id], {});
    const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    const link = xml.slice(xml.indexOf('<w:hyperlink'), xml.indexOf('</w:hyperlink>'));
    expect(link).toContain('Book now');
    expect(link).toContain('w:val="FFFFFF"');
    expect(link).toContain('w:fill="0B3D91"');
    expect(link).not.toContain('w:val="0563C1"');
  });
});
