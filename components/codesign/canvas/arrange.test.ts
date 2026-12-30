import { describe, expect, it } from 'vitest';
import type { Board, DesignElement } from '@/lib/codesign/types';
import { alignOps, distributeOps, duplicateBoard, nudgeOps, resizeOps } from './arrange';

const board = (id: string, x: number, y: number, w = 100, h = 100): Board =>
  ({ id, name: id, page: 'p1', kind: 'screen', x, y, w, h, root: { id: `${id}-root`, tag: 'div', style: {}, children: [] } }) as Board;

describe('alignOps', () => {
  it('aligns the left edges to the leftmost board', () => {
    expect(alignOps([board('a', 40, 0), board('b', 10, 0, 50), board('c', 90, 0)], 'left')).toEqual([
      { op: 'board.set', board: 'a', set: { x: 10 } },
      { op: 'board.set', board: 'c', set: { x: 10 } },
    ]);
  });

  it('centres boards on their shared middle and aligns the bottoms', () => {
    const ops = alignOps([board('a', 0, 0, 100, 100), board('b', 0, 0, 40, 40)], 'centre-x');
    expect(ops).toEqual([{ op: 'board.set', board: 'b', set: { x: 30 } }]);
    expect(alignOps([board('a', 0, 0, 100, 100), board('b', 0, 50, 40, 40)], 'bottom')).toEqual([
      { op: 'board.set', board: 'b', set: { y: 60 } },
    ]);
  });

  it('does nothing with fewer than two boards', () => {
    expect(alignOps([board('a', 0, 0)], 'left')).toEqual([]);
  });
});

describe('distributeOps', () => {
  it('spaces the middle boards so the gaps are equal, keeping the outer two in place', () => {
    const ops = distributeOps([board('a', 0, 0, 20), board('b', 50, 0, 20), board('c', 200, 0, 20)], 'x');
    expect(ops).toEqual([{ op: 'board.set', board: 'b', set: { x: 100 } }]);
  });
});

describe('nudgeOps', () => {
  it('moves a board by whole pixels', () => {
    expect(nudgeOps(board('a', 10, 20), 1, -10)).toEqual([{ op: 'board.set', board: 'a', set: { x: 11, y: 10 } }]);
  });
});

describe('resizeOps', () => {
  it('changes the size from the bottom-right corner and never goes below the minimum', () => {
    expect(resizeOps(board('a', 0, 0, 100, 100), 30, -200)).toEqual([{ op: 'board.set', board: 'a', set: { w: 130, h: 40 } }]);
  });
});

describe('duplicateBoard', () => {
  it('copies the boards tree with new ids, offset on the canvas, and names the copy', () => {
    const source = board('a', 10, 10);
    source.root = { id: 'a-root', tag: 'div', style: { color: 'red' }, children: [{ id: 'title', tag: 'h1', style: {}, children: [{ text: 'Hi' }] } as DesignElement] };
    let n = 0;
    const copy = duplicateBoard(source, 'copy-id', () => `n${++n}`, { dx: 40, dy: 40 });
    expect(copy.id).toBe('copy-id');
    expect(copy.name).toBe('a copy');
    expect(copy.x).toBe(50);
    expect(copy.root.id).toBe('n1');
    expect((copy.root.children[0] as DesignElement).id).toBe('n2');
    expect(copy.root.style).toEqual({ color: 'red' });
    expect(source.root.id).toBe('a-root');
  });
});
