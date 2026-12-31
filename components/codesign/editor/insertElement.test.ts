import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@/lib/codesign/types';
import { freeSpot, insertPoint, newElement, TEXT_STANDIN } from './insertElement';

describe('newElement', () => {
  it('makes a text element with the ink colour and a line of words to type over', () => {
    const el = newElement('text', 'tx1', { x: 40, y: 50 });
    expect(el).toMatchObject({ id: 'tx1', tag: 'p', children: [{ text: 'Text' }] });
    expect(el.style).toMatchObject({ position: 'absolute', left: '40px', top: '50px', color: 'var(--colour-ink)', margin: '0' });
  });

  it('makes a rectangle and a circle in the accent colour, the circle with a round corner radius', () => {
    expect(newElement('rectangle', 'r1', { x: 0, y: 0 }).style).toMatchObject({ 'background-color': 'var(--colour-accent)', width: '160px', height: '100px' });
    const circle = newElement('circle', 'c1', { x: 0, y: 0 });
    expect(circle.style).toMatchObject({ 'border-radius': '50%', width: '120px', height: '120px' });
  });

  it('makes an arrow as a bar with a fixed head at its right end, so the head keeps its size when the arrow is stretched', () => {
    const arrow = newElement('arrow', 'ar1', { x: 30, y: 40 });
    expect(arrow).toMatchObject({ id: 'ar1', tag: 'div', style: { position: 'absolute', left: '30px', top: '40px', width: '200px', height: '16px' } });
    const [bar, head] = arrow.children as DesignElement[];
    expect(bar).toMatchObject({ tag: 'div', style: { left: '0', right: '8px', height: '3px', 'background-color': 'var(--colour-ink)' } });
    expect(head).toMatchObject({ tag: 'svg', attrs: { viewBox: '0 0 14 14' }, style: { position: 'absolute', right: '0px', width: '14px', height: '14px' } });
    expect(head!.children[0]).toMatchObject({ tag: 'polygon', attrs: { points: '0,0 14,7 0,14' } });
  });

  it('makes a line as a thin ink bar', () => {
    expect(newElement('line', 'l1', { x: 0, y: 0 }).style).toMatchObject({ height: '2px', 'background-color': 'var(--colour-ink)' });
  });
});

describe('insertPoint', () => {
  it('puts the new element at the centre of the view, so it lands where the person is looking', () => {
    expect(insertPoint({ w: 400, h: 300 }, { x: 200, y: 150 }, { w: 160, h: 100 })).toEqual({ x: 120, y: 100 });
  });

  it('keeps the element inside the board when the view centre is at its edge', () => {
    expect(insertPoint({ w: 400, h: 300 }, { x: 0, y: 0 }, { w: 160, h: 100 })).toEqual({ x: 0, y: 0 });
    expect(insertPoint({ w: 400, h: 300 }, { x: 400, y: 300 }, { w: 160, h: 100 })).toEqual({ x: 240, y: 200 });
  });

  it('stays put when the new element would cover nothing, and steps down and right past what it would cover', () => {
    const size = { w: 50, h: 50 };
    expect(freeSpot({ x: 100, y: 100 }, [{ x: 0, y: 0, w: 50, h: 50 }], size)).toEqual({ x: 100, y: 100 });
    expect(freeSpot({ x: 100, y: 100 }, [{ x: 90, y: 90, w: 50, h: 50 }], size)).toEqual({ x: 148, y: 148 });
    expect(freeSpot({ x: 100, y: 100 }, [{ x: 90, y: 90, w: 50, h: 50 }, { x: 148, y: 148, w: 10, h: 10 }], size)).toEqual({ x: 172, y: 172 });
    // Nowhere clear on the board: the spot it was given, not some far corner of it.
    expect(freeSpot({ x: 100, y: 100 }, [{ x: 0, y: 0, w: 5000, h: 5000 }], size)).toEqual({ x: 100, y: 100 });
  });
});

describe('newElement on a board', () => {
  it('sizes text to the board and takes the words it is given, with the stand-in as the default', () => {
    const slide = newElement('text', 'tx2', { x: 10, y: 20 }, { kind: 'slide', w: 1920, h: 1080 }, 'Garden open day');
    expect(slide).toMatchObject({ children: [{ text: 'Garden open day' }] });
    expect(slide.style).toMatchObject({ 'font-size': '54px' });
    expect(newElement('text', 'tx3', { x: 0, y: 0 }, { kind: 'slide', w: 1920, h: 1080 })).toMatchObject({ children: [{ text: TEXT_STANDIN }] });
  });
});
