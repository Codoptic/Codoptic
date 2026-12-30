import { describe, expect, it } from 'vitest';
import { newDesign } from '@/lib/codesign/template';
import type { Board, Design } from '@/lib/codesign/types';
import { boardSrcdoc } from './boardSrcdoc';

const board = {
  id: 'b1', name: 'Home', page: 'page-1', kind: 'screen', x: 0, y: 0, w: 320, h: 200,
  root: { id: 'r1', tag: 'div', style: { color: 'var(--colour-accent)' }, children: [{ text: '<script>alert(1)</script>' }] },
} as Board;
const design: Design = { ...newDesign('abcdef0123456789', 'Test', 'screen', 1000), boards: [board], tokens: [{ name: 'colour-accent', value: '#2F6FED', kind: 'colour' }] };

describe('boardSrcdoc', () => {
  it('draws the board with its tokens as custom properties and its elements with their ids', () => {
    const html = boardSrcdoc(design, 'b1');
    expect(html).toContain('--colour-accent: #2F6FED;');
    expect(html).toContain('data-cid="r1"');
  });

  it('never lets board text become markup, and carries the locked-down policy', () => {
    const html = boardSrcdoc(design, 'b1');
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain("default-src 'none'");
  });
});
