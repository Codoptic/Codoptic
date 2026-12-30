import { describe, expect, it } from 'vitest';
import { insertPoint, newElement } from './insertElement';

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
});
