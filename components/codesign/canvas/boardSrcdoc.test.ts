import { describe, expect, it } from 'vitest';
import type { Board, Token } from '@/lib/codesign/types';
import { boardSrcdoc } from './boardSrcdoc';

const board = {
  id: 'b1', name: 'Home', page: 'p1', kind: 'screen', x: 0, y: 0, w: 320, h: 200,
  root: { id: 'r1', tag: 'div', style: { color: 'var(--colour-accent)' }, children: [{ text: '<script>alert(1)</script>' }] },
} as Board;
const tokens: Token[] = [{ name: 'colour-accent', value: '#2F6FED', kind: 'colour' }];

describe('boardSrcdoc', () => {
  it('draws the board with its tokens as custom properties', () => {
    const html = boardSrcdoc(board, tokens);
    expect(html).toContain('--colour-accent:#2F6FED');
    expect(html).toContain('data-cid="r1"');
  });

  it('never lets board text become markup, and carries a locked-down policy', () => {
    const html = boardSrcdoc(board, tokens);
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain("default-src 'none'");
  });

  it('strips characters a token value could use to break out of its style', () => {
    const html = boardSrcdoc(board, [{ name: 'colour-accent', value: 'red</style><script>', kind: 'colour' }]);
    expect(html).not.toContain('</style><script>');
  });
});
