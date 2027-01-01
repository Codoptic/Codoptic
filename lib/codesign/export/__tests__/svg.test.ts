import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { DesignElement } from '../../types';
import { escapeXml, exportBoardSvg, safeHref, svgDocument, svgNotes } from '../svg';

describe('SVG text and pictures are escaped and checked', () => {
  it('escapes the five characters that can break XML', () => {
    expect(escapeXml(`<a href="x">Tom & 'Jo'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;Tom &amp; &apos;Jo&apos;&lt;/a&gt;');
  });

  it('keeps only picture data addresses, never an outside or script address', () => {
    expect(safeHref('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(safeHref('https://example.com/x.png')).toBeUndefined();
    expect(safeHref('javascript:alert(1)')).toBeUndefined();
    expect(safeHref('data:text/html;base64,AAAA')).toBeUndefined();
  });

  it('writes text as <text> with its font named, and never a foreignObject', () => {
    const svg = svgDocument(200, 100, [
      { kind: 'rect', x: 0, y: 0, w: 200, h: 100, fill: 'rgb(1, 2, 3)', rx: 12 },
      { kind: 'text', x: 10, y: 30, w: 80, text: 'Hi <b>&', family: '"Inter", sans-serif', size: 16, weight: '700', fill: 'rgb(0, 0, 0)' },
      { kind: 'image', x: 0, y: 0, w: 10, h: 10, href: 'https://example.com/x.png' },
    ], 'Home');
    expect(svg).toContain('<text x="10" y="30" font-family="&quot;Inter&quot;, sans-serif" font-size="16" font-weight="700" textLength="80" lengthAdjust="spacingAndGlyphs" fill="rgb(0, 0, 0)" xml:space="preserve">Hi &lt;b&gt;&amp;</text>');
    expect(svg).toContain('rx="12"');
    expect(svg).toContain('<title>Home</title>');
    expect(svg).not.toContain('foreignObject');
    expect(svg).not.toContain('example.com');
  });

  it('names what was not kept, in plain words', () => {
    expect(svgNotes({ gradients: 0, shadows: 0, borders: 0, missingPictures: 0 })).toEqual(['Text is kept as text, with its font named. Install that font to edit it the same way.']);
    expect(svgNotes({ gradients: 2, shadows: 1, borders: 0, missingPictures: 1 }).join(' ')).toContain('1 shadow was not kept');
    expect(svgNotes({ gradients: 2, shadows: 1, borders: 0, missingPictures: 1 }).join(' ')).toContain('2 gradients were not kept');
  });
});

describe('one board as SVG, read from the browser', () => {
  it('keeps the words as text, and draws the card as a filled shape', async () => {
    const design = newDesign('0123456789abcdef', 'SVG check', 'screen', 0);
    const board = design.boards[0]!;
    const title: DesignElement = { id: 'title', tag: 'h1', style: { margin: '0', color: 'rgb(20, 20, 20)', 'font-size': '40px' }, children: [{ text: 'Tom & <Jo>' }] };
    const card: DesignElement = { id: 'card', tag: 'div', style: { width: '200px', height: '100px', 'border-radius': '12px', 'background-color': 'rgb(190, 220, 255)' }, children: [] };
    board.root.children = [title, card];
    const { svg, notes } = await exportBoardSvg(design, board.id, {});
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('>Tom &amp; &lt;Jo&gt;</text>');
    expect(svg).toContain('fill="rgb(190, 220, 255)"');
    expect(svg).not.toContain('foreignObject');
    expect(notes[0]).toContain('kept as text');
  }, 60_000);
});
