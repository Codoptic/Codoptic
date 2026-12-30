import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@/lib/codesign/types';
import { isTextual, moveStyle, parentOf, reorderIndex, resizeStyle, findElement, textOf, cloneElement } from './elements';

const tree: DesignElement = {
  id: 'root', tag: 'div', style: {}, children: [
    { id: 'row', tag: 'div', style: { display: 'flex' }, children: [
      { id: 'a', tag: 'span', style: {}, children: [{ text: 'Hello' }] },
      { id: 'b', tag: 'span', style: { transform: 'rotate(4deg) translate(10px, 5px)' }, children: [{ text: 'Two' }, { text: ' words' }] },
    ] },
  ],
};

describe('findElement and parentOf', () => {
  it('finds an element and its parent anywhere in the tree', () => {
    expect(findElement(tree, 'b')?.id).toBe('b');
    expect(parentOf(tree, 'b')?.id).toBe('row');
    expect(findElement(tree, 'missing')).toBeNull();
    expect(parentOf(tree, 'root')).toBeNull();
  });
});

describe('moveStyle', () => {
  it('moves by a translate and keeps the other transforms the element already has', () => {
    expect(moveStyle({ transform: 'rotate(4deg) translate(10px, 5px)' }, 3, -2)).toEqual({ transform: 'translate(13px, 3px) rotate(4deg)' });
  });

  it('starts a translate when there is none', () => {
    expect(moveStyle({}, 1, 1)).toEqual({ transform: 'translate(1px, 1px)' });
  });
});

describe('resizeStyle', () => {
  it('sets a width and height in whole pixels, never below one', () => {
    expect(resizeStyle(120.4, 0)).toEqual({ width: '120px', height: '1px' });
  });
});

describe('text', () => {
  it('reads the words of an element and says whether they can be edited in place', () => {
    const b = findElement(tree, 'b')!;
    expect(textOf(b)).toBe('Two words');
    expect(isTextual(b)).toBe(true);
    expect(isTextual(findElement(tree, 'row')!)).toBe(false);
  });
});

describe('reorderIndex', () => {
  it('places a dragged item before every sibling whose centre is further along', () => {
    expect(reorderIndex([10, 50, 90], 30)).toBe(1);
    expect(reorderIndex([10, 50, 90], 100)).toBe(3);
    expect(reorderIndex([10, 50, 90], 0)).toBe(0);
  });
});

describe('cloneElement', () => {
  it('copies an element and its children with new ids, keeping the style and words', () => {
    let n = 0;
    const src = { id: 'a', tag: 'div' as const, style: { width: '10px' }, children: [{ id: 'b', tag: 'p' as const, style: {}, children: [{ text: 'hi' }] }, { text: ' there' }] };
    const copy = cloneElement(src, () => `new${++n}`);
    expect(copy.id).toBe('new1');
    expect(copy.style).toEqual({ width: '10px' });
    expect((copy.children[0] as typeof src).id).toBe('new2');
    expect(copy.children[1]).toEqual({ text: ' there' });
    expect(src.id).toBe('a');
  });
});
