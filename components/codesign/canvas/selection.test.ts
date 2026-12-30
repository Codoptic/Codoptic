import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@/lib/codesign/types';
import { ancestorsOf, levelDown, levelUp, marqueeHits, outermostOf, outermostOfEach, toggleSelection } from './selection';

const el = (id: string, children: DesignElement['children'] = []): DesignElement => ({ id, tag: 'div', style: {}, children });
const tree = el('root', [el('card', [el('title'), el('body', [el('price')])]), el('footer')]);

describe('toggleSelection', () => {
  it('a plain click selects only what was clicked', () => {
    expect(toggleSelection(['a', 'b'], 'c', false)).toEqual(['c']);
  });

  it('shift-click adds, and removes what is already selected', () => {
    expect(toggleSelection(['a'], 'b', true)).toEqual(['a', 'b']);
    expect(toggleSelection(['a', 'b'], 'a', true)).toEqual(['b']);
  });

  it('a click on nothing clears the selection', () => {
    expect(toggleSelection(['a'], null, false)).toEqual([]);
  });
});

describe('marqueeHits', () => {
  const items = [
    { id: 'inside', box: { x: 10, y: 10, w: 20, h: 20 } },
    { id: 'across', box: { x: 40, y: 10, w: 40, h: 20 } },
    { id: 'outside', box: { x: 200, y: 200, w: 10, h: 10 } },
  ];

  it('a left-to-right marquee takes what it fully encloses', () => {
    expect(marqueeHits({ x: 0, y: 0, w: 60, h: 40 }, items, 'enclosed')).toEqual(['inside']);
  });

  it('a right-to-left marquee takes anything it touches, so the drag direction is the choice', () => {
    expect(marqueeHits({ x: 60, y: 40, w: -60, h: -40 }, items, 'touched')).toEqual(['inside', 'across']);
  });
});

describe('ancestors and Escape', () => {
  it('lists the element and its parents from the root down, for breadcrumbs', () => {
    expect(ancestorsOf(tree, 'price')).toEqual(['root', 'card', 'body', 'price']);
  });

  it('returns nothing for an unknown element', () => {
    expect(ancestorsOf(tree, 'missing')).toBeNull();
  });

  it('Escape goes up to the parent, and stops at the board', () => {
    expect(levelUp(tree, 'price')).toBe('body');
    expect(levelUp(tree, 'card')).toBe('root');
    expect(levelUp(tree, 'root')).toBeNull();
  });
});

describe('click, double-click and marquee rules', () => {
  // root > card > body > price ; root > footer
  it('a click selects the outermost element under the pointer', () => {
    expect(outermostOf(tree, 'price')).toBe('card');
    expect(outermostOf(tree, 'footer')).toBe('footer');
  });
  it('the root and anything outside the tree select nothing', () => {
    expect(outermostOf(tree, 'root')).toBeNull();
    expect(outermostOf(tree, 'nowhere')).toBeNull();
  });
  it('a double-click goes one level in, towards the element under the pointer', () => {
    expect(levelDown(tree, 'card', 'price')).toBe('body');
    expect(levelDown(tree, 'body', 'price')).toBe('price');
  });
  it('a double-click on an element the pointer is not inside starts again at the outermost one', () => {
    expect(levelDown(tree, 'footer', 'price')).toBe('card');
    expect(levelDown(tree, null, 'price')).toBe('card');
  });
  it('a marquee selects the outermost elements it touches, once each', () => {
    expect(outermostOfEach(tree, ['price', 'title', 'footer'])).toEqual(['card', 'footer']);
  });
});
