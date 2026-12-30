import { describe, expect, it } from 'vitest';
import { boardIdsInOrder, readingOrder } from '../order';

const at = (id: string, x: number, y = 0, page = 'p1') => ({ id, x, y, h: 720, page });

describe('the order boards are read in', () => {
  it('follows their places, not the order they were saved in', () => {
    expect(readingOrder([at('product', 2720), at('cover', 0), at('ask', 5440), at('problem', 1360)]).map((b) => b.id)).toEqual(['cover', 'problem', 'product', 'ask']);
  });

  it('reads one row, then the row below it, and forgives a small nudge', () => {
    expect(readingOrder([at('d', 1360, 800), at('b', 1360, 30), at('c', 0, 800), at('a', 0, 40)]).map((b) => b.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps pages apart, in the order of the design’s pages', () => {
    expect(boardIdsInOrder({ boards: [at('x', 0, 0, 'p2'), at('y', 900, 0, 'p1')], pages: [{ id: 'p1' }, { id: 'p2' }] })).toEqual(['y', 'x']);
  });
});
