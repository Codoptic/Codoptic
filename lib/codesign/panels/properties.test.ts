import { describe, expect, it } from 'vitest';
import type { DesignElement, Token } from '@/lib/codesign/types';
import {
  adjustNumber,
  colourHex,
  fieldValue,
  parseNumber,
  positionOf,
  propertySet,
  tokenNameOf,
  tokenRef,
  tokensFor,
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
