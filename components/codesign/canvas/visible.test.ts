import { describe, expect, it } from 'vitest';
import type { Board } from '@/lib/codesign/types';
import { boardScreenRect, pageBounds, visibleBoards } from './visible';
import type { View } from './viewport';

const board = (id: string, x: number, y: number, w = 100, h = 100): Board =>
  ({ id, name: id, page: 'p1', kind: 'screen', x, y, w, h, root: { id: `${id}-root`, tag: 'div', style: {}, children: [] } }) as Board;

const view: View = { x: 0, y: 0, zoom: 1 };
const viewport = { w: 400, h: 300 };

describe('boardScreenRect', () => {
  it('places a board on the screen by the view and the zoom', () => {
    expect(boardScreenRect(board('a', 50, 20, 100, 40), { x: 10, y: 0, zoom: 2 })).toEqual({ x: 80, y: 40, w: 200, h: 80 });
  });
});

describe('visibleBoards', () => {
  it('keeps the boards that touch the viewport, and leaves out the rest so they are not mounted', () => {
    const boards = [board('on', 10, 10), board('far', 5000, 5000), board('edge', 420, 0)];
    expect(visibleBoards(boards, view, viewport, 0).map((b) => b.id)).toEqual(['on']);
  });

  it('keeps boards within the margin, so they are ready before they scroll in', () => {
    const boards = [board('near', 420, 0)];
    expect(visibleBoards(boards, view, viewport, 50).map((b) => b.id)).toEqual(['near']);
  });
});

describe('pageBounds', () => {
  it('is the box that holds every board on the page, or nothing for an empty page', () => {
    expect(pageBounds([board('a', 0, 0, 100, 100), board('b', 200, 50, 50, 50)])).toEqual({ x: 0, y: 0, w: 250, h: 100 });
    expect(pageBounds([])).toBeNull();
  });
});
