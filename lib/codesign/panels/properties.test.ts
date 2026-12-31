import { describe, expect, it } from 'vitest';
import type { DesignElement, Token } from '@/lib/codesign/types';
import {
  adjustNumber,
  offsetForDrawn,
  colourHex,
  fieldValue,
  parseNumber,
  positionOf,
  propertySet,
  tokenNameOf,
  tokenRef,
  tokensFor,
  drawnValue,
  kindOf,
} from './properties';

const el = (id: string, style: Record<string, string> = {}, extra: Partial<DesignElement> = {}): DesignElement => ({
  id, tag: 'div', style, children: [], ...extra,
});

describe('parseNumber', () => {
  it('reads a number with its unit', () => {
    expect(parseNumber('12px')).toEqual({ n: 12, unit: 'px' });
    expect(parseNumber('1.5')).toEqual({ n: 1.5, unit: '' });
    expect(parseNumber('-4px')).toEqual({ n: -4, unit: 'px' });
    expect(parseNumber('50%')).toEqual({ n: 50, unit: '%' });
  });
  it('gives nothing for words, token references and empty values', () => {
    expect(parseNumber('auto')).toBeNull();
    expect(parseNumber('var(--space-3)')).toBeNull();
    expect(parseNumber('')).toBeNull();
  });
});

describe('adjustNumber', () => {
  it('steps by one, or by ten when shift is held, keeping the unit', () => {
    expect(adjustNumber('12px', 1)).toBe('13px');
    expect(adjustNumber('12px', 10)).toBe('22px');
    expect(adjustNumber('1.5', -1)).toBe('0.5');
  });
  it('never goes below zero for a length', () => {
    expect(adjustNumber('2px', -10)).toBe('0px');
  });
  it('starts from zero when the value is not a number', () => {
    expect(adjustNumber('', 1)).toBe('1px');
  });
  it('rounds to two decimals', () => {
    expect(adjustNumber('0.1px', 0.2)).toBe('0.3px');
  });
});

describe('tokens', () => {
  it('recognises a token reference and gives its name', () => {
    expect(tokenNameOf('var(--space-3)')).toBe('space-3');
    expect(tokenNameOf('12px')).toBeNull();
    expect(tokenRef('colour-accent')).toBe('var(--colour-accent)');
  });
  it('lists only tokens of the kind a field takes', () => {
    const tokens: Token[] = [
      { name: 'colour-accent', value: '#1d4ed8', kind: 'colour' },
      { name: 'space-3', value: '12px', kind: 'space' },
    ];
    expect(tokensFor(tokens, 'colour').map((t) => t.name)).toEqual(['colour-accent']);
    expect(tokensFor(tokens, 'space').map((t) => t.name)).toEqual(['space-3']);
  });
});

describe('fieldValue', () => {
  it('shows the value when every selected element has the same one', () => {
    const v = fieldValue([el('a', { gap: '8px' }), el('b', { gap: '8px' })], 'gap');
    expect(v).toEqual({ state: 'same', value: '8px' });
  });
  it('says mixed when the selected elements differ', () => {
    expect(fieldValue([el('a', { gap: '8px' }), el('b', { gap: '4px' })], 'gap')).toEqual({ state: 'mixed' });
  });
  it('says unset when no element has the property', () => {
    expect(fieldValue([el('a'), el('b')], 'gap')).toEqual({ state: 'unset' });
  });
  it('treats one with and one without the property as mixed', () => {
    expect(fieldValue([el('a', { gap: '8px' }), el('b')], 'gap')).toEqual({ state: 'mixed' });
  });
});

describe('colourHex', () => {
  it('turns an rgb colour into a hex value for the picker', () => {
    expect(colourHex('rgb(29, 78, 216)')).toBe('#1d4ed8');
    expect(colourHex('#1D4ED8')).toBe('#1d4ed8');
  });
  it('gives nothing for a token or a word the picker cannot show', () => {
    expect(colourHex('var(--colour-accent)')).toBeNull();
    expect(colourHex('transparent')).toBeNull();
  });
});

describe('positionOf and propertySet', () => {
  it('reads the offset from the translate transform', () => {
    expect(positionOf(el('a', { transform: 'translate(12px, -4px) rotate(2deg)' }))).toEqual({ x: 12, y: -4 });
    expect(positionOf(el('a'))).toEqual({ x: 0, y: 0 });
  });
  it('sets one axis and keeps the other and any other transform', () => {
    const style = { transform: 'translate(12px, 5px) rotate(2deg)' };
    expect(propertySet(style, 'x', '20px')).toEqual({ transform: 'translate(20px, 5px) rotate(2deg)' });
    expect(propertySet(style, 'y', '')).toEqual({ transform: 'translate(12px, 0px) rotate(2deg)' });
  });
  it('sets an ordinary property as a one-key change', () => {
    expect(propertySet({}, 'gap', '8px')).toEqual({ gap: '8px' });
  });
});

describe('drawnValue', () => {
  it('gives the size, colour and font the canvas drew, and nothing it did not report', () => {
    const box = { x: 0, y: 0, w: 210.4, h: 95.5, scrollW: 0, scrollH: 0, size: 52, colour: 'rgb(0, 0, 0)', font: 'Courier New' };
    expect(drawnValue(box, 'width')).toBe('210px');
    expect(drawnValue(box, 'height')).toBe('96px');
    expect(drawnValue(box, 'font-size')).toBe('52px');
    expect(drawnValue(box, 'color')).toBe('rgb(0, 0, 0)');
    expect(drawnValue(box, 'font-family')).toBe('Courier New');
    expect(drawnValue(box, 'gap')).toBeUndefined();
    expect(drawnValue(undefined, 'width')).toBeUndefined();
  });
});

describe('kindOf', () => {
  const el = (tag: string, style: Record<string, string> = {}, children: DesignElement['children'] = []): DesignElement => ({ id: `e-${tag}`, tag: tag as DesignElement['tag'], style, children });
  it('knows a heading with words from a row, and a grid from a flex row', () => {
    expect(kindOf([el('h1', {}, [{ text: 'Hi' }])])).toMatchObject({ words: true, container: false });
    expect(kindOf([el('div', { display: 'flex', 'flex-direction': 'row' })])).toMatchObject({ container: true, flex: true, grid: false });
    expect(kindOf([el('div', { display: 'grid' })])).toMatchObject({ container: true, grid: true, flex: false });
    expect(kindOf([el('img')])).toMatchObject({ picture: true });
    expect(kindOf([el('a')])).toMatchObject({ link: true, words: true });
  });
});

describe('X and Y as the drawn position', () => {
  it('shows the position the canvas draws, in pixels, rounded', () => {
    expect(drawnValue({ x: 120.4, y: 40, w: 10, h: 10 }, 'x')).toBe('120px');
    expect(drawnValue({ x: 120.4, y: 40.6, w: 10, h: 10 }, 'y')).toBe('41px');
  });

  it('turns a typed position into the offset to write, from where the element is drawn now', () => {
    // Drawn at 120 with an offset of 10 (so 110 before the offset): typing 150 writes an offset of 40.
    expect(offsetForDrawn(10, 120, 150)).toBe(40);
    expect(offsetForDrawn(0, 120, 120)).toBe(0);
  });
});
