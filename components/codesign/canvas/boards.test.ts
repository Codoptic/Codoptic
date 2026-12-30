import { describe, expect, it } from 'vitest';
import type { Board } from '@/lib/codesign/types';
import { jumpTarget, newBoardFrom, nextBoardPlace, wrapRows } from './boards';

const board = (id: string, x: number, y: number, w = 100, h = 100, extra: Partial<Board> = {}): Board =>
  ({ id, name: id, page: 'p1', kind: 'screen', x, y, w, h, root: { id: `${id}-root`, tag: 'div', style: {}, children: [] }, ...extra }) as Board;

describe('nextBoardPlace', () => {
  it('puts a new board a gap to the right of the rightmost board, level with the first', () => {
    expect(nextBoardPlace([board('a', 0, 0), board('b', 200, 40, 100)])).toEqual({ x: 348, y: 0 });
  });

  it('starts at the origin when the page has no boards', () => {
    expect(nextBoardPlace([])).toEqual({ x: 0, y: 0 });
  });
});

describe('newBoardFrom', () => {
  it('copies the size, kind and look of the source board, with new ids and no elements', () => {
    const source = board('a', 0, 0, 390, 844, { kind: 'screen', root: { id: 'root', tag: 'div', style: { width: '390px', height: '844px', background: 'var(--colour-paper)', padding: '64px' }, children: [{ id: 'x', tag: 'p', style: {}, children: [{ text: 'Hi' }] }] } });
    const made = newBoardFrom(source, 'p1', { x: 348, y: 0 }, 'nb', 'nb-root', 'Screen 2');
    expect(made).toMatchObject({ id: 'nb', name: 'Screen 2', page: 'p1', kind: 'screen', x: 348, y: 0, w: 390, h: 844 });
    expect(made.root).toMatchObject({ id: 'nb-root', tag: 'div', children: [] });
    expect(made.root.style).toEqual({ width: '390px', height: '844px', background: 'var(--colour-paper)', padding: '64px' });
  });
});

describe('jumpTarget', () => {
  const row = [board('a', 0, 0), board('b', 200, 0), board('c', 400, 0)];

  it('moves to the next and previous board in reading order', () => {
    expect(jumpTarget(row, 'b', 'next')).toBe('c');
    expect(jumpTarget(row, 'b', 'prev')).toBe('a');
  });

  it('stays put at either end, and says so with null', () => {
    expect(jumpTarget(row, 'c', 'next')).toBeNull();
    expect(jumpTarget(row, 'a', 'prev')).toBeNull();
  });
});

describe('wrapRows', () => {
  it('lays boards in rows of four, from the first board’s place, with a gap', () => {
    const five = Array.from({ length: 5 }, (_, i) => board(`b${i}`, i * 500, 0, 400, 300));
    expect(wrapRows(five, 4, 48)).toEqual([
      { id: 'b0', x: 0, y: 0 }, { id: 'b1', x: 448, y: 0 }, { id: 'b2', x: 896, y: 0 }, { id: 'b3', x: 1344, y: 0 },
      { id: 'b4', x: 0, y: 348 },
    ]);
  });
});
