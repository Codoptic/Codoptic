import { describe, expect, it } from 'vitest';
import type { Board, Design } from '@/lib/codesign/types';
import { boardNamed, clickCommand, fitScale, fluidDesign, goBack, keyCommand, presentModeOf, progressText, safeHref, stepIndex, visit } from './presentModel';

const board = (id: string, kind: Board['kind']): Board => ({ id, name: id, page: 'page-1', kind, x: 0, y: 0, w: 100, h: 100, root: { id: 'root', tag: 'div', style: {}, children: [] } });
const design = (boards: Board[]) => ({ boards } as unknown as Design);

describe('presenting', () => {
  it('presents slides unless every board is an app or web screen', () => {
    expect(presentModeOf(design([board('a', 'slide'), board('b', 'slide')]))).toBe('slides');
    expect(presentModeOf(design([board('a', 'screen'), board('b', 'screen')]))).toBe('prototype');
    expect(presentModeOf(design([board('a', 'screen'), board('b', 'poster')]))).toBe('slides');
    expect(presentModeOf(design([board('a', 'slide')]), 'web')).toBe('web');
    expect(presentModeOf(design([board('a', 'slide')]), 'nonsense')).toBe('slides');
  });

  it('moves one step and never past either end', () => {
    expect(stepIndex(0, 3, -1)).toBe(0);
    expect(stepIndex(1, 3, 1)).toBe(2);
    expect(stepIndex(2, 3, 1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(0);
  });

  it('reads the keys: arrows, space and paging move; Escape always leaves', () => {
    expect(keyCommand('ArrowRight')).toBe('next');
    expect(keyCommand(' ')).toBe('next');
    expect(keyCommand('PageUp')).toBe('prev');
    expect(keyCommand('Home')).toBe('first');
    expect(keyCommand('End')).toBe('last');
    expect(keyCommand('Escape')).toBe('exit');
    expect(keyCommand('n')).toBe('notes');
    expect(keyCommand('q')).toBeNull();
  });

  it('sends a click on the left third back and any other click on', () => {
    expect(clickCommand(100, 900)).toBe('prev');
    expect(clickCommand(500, 900)).toBe('next');
    expect(clickCommand(10, 0)).toBe('next');
  });

  it('fits a board inside the space without going past either edge', () => {
    expect(fitScale(1440, 900, 720, 450)).toBe(0.5);
    expect(fitScale(390, 844, 1000, 400)).toBeCloseTo(400 / 844);
    expect(fitScale(0, 0, 100, 100)).toBe(1);
  });

  it('says where the presentation is, in words', () => {
    expect(progressText(2, 12)).toBe('3 of 12');
    expect(progressText(0, 0)).toBe('No boards');
  });

  it('keeps the back history for prototype links', () => {
    let history = visit([], 'home', 'login');
    history = visit(history, 'login', 'home2');
    expect(history).toEqual(['home', 'login']);
    const back = goBack(history);
    expect(back.target).toBe('login');
    expect(back.history).toEqual(['home']);
    expect(goBack([]).target).toBeNull();
    expect(visit(['a'], 'a', 'a')).toEqual(['a']);
  });

  it('opens only web addresses from a press', () => {
    expect(safeHref('https://example.com/a')).toBe('https://example.com/a');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('file:///etc/passwd')).toBeNull();
    expect(safeHref('not a link')).toBeNull();
  });

  it('lays a web page out for the width of its frame, without changing the design', () => {
    const d = design([board('a', 'screen')]);
    const fluid = fluidDesign(d, 'a');
    expect(fluid.boards[0]!.root.style.width).toBe('100%');
    expect(fluid.boards[0]!.root.style['min-height']).toBe('100px');
    expect(d.boards[0]!.root.style.width).toBeUndefined();
  });
});

describe('boardNamed', () => {
  const board = (id: string, root: string) => ({ id, root: { id: root } }) as unknown as Board;

  it('finds a board by its id', () => {
    expect(boardNamed([board('home', 'home-root'), board('prices', 'prices-root')], 'prices')).toBe('prices');
  });

  it('finds a board by its root id when only one board has that root', () => {
    expect(boardNamed([board('home', 'home-root'), board('prices', 'prices-root')], 'prices-root')).toBe('prices');
  });

  it('names no board for a root id that several boards share, so "#root" never opens the wrong screen', () => {
    expect(boardNamed([board('board-1', 'root'), board('board-2', 'root')], 'root')).toBeUndefined();
  });

  it('prefers a board whose id is the name, even when another board has that name as its root', () => {
    expect(boardNamed([board('root', 'x'), board('board-2', 'root')], 'root')).toBe('root');
  });
});
