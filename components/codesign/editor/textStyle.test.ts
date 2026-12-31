import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@/lib/codesign/types';
import { alignOf, alignSet, boldSet, isBold, isItalic, isTextElement, italicSet, listElement, listOn, resetTextSet } from './textStyle';

const para: DesignElement = { id: 't', tag: 'p', style: { 'font-size': '16px' }, children: [{ text: 'Four bags' }] };

describe('text bar rules', () => {
  it('treats words as text and pictures or boxes as not text', () => {
    expect(isTextElement({ tag: 'p' })).toBe(true);
    expect(isTextElement({ tag: 'h2' })).toBe(true);
    expect(isTextElement({ tag: 'ul' })).toBe(true);
    expect(isTextElement({ tag: 'img' })).toBe(false);
    expect(isTextElement({ tag: 'div' })).toBe(false);
  });

  it('turns bold on from regular and off again, as one style change each', () => {
    expect(isBold({})).toBe(false);
    expect(boldSet({})).toEqual({ 'font-weight': '700' });
    expect(isBold({ 'font-weight': '700' })).toBe(true);
    expect(boldSet({ 'font-weight': '700' })).toEqual({ 'font-weight': '400' });
  });

  it('sets the alignment and reads it back', () => {
    expect(alignSet('center')).toEqual({ 'text-align': 'center' });
    expect(alignOf({ 'text-align': 'right' })).toBe('right');
    expect(alignOf({})).toBeNull();
  });

  it('wraps the words in a bulleted or numbered list, keeping the id and the words', () => {
    const bullet = listElement(para, 'bullet');
    expect(bullet.id).toBe('t');
    expect(bullet.tag).toBe('ul');
    expect(bullet.style['list-style-type']).toBe('disc');
    expect(bullet.style['font-size']).toBe('16px');
    expect(bullet.children).toEqual([{ id: 't-item', tag: 'li', style: {}, children: [{ text: 'Four bags' }] }]);
    expect(listElement(para, 'numbered').tag).toBe('ol');
    expect(listOn(bullet, 'bullet')).toBe(true);
    expect(listOn(bullet, 'numbered')).toBe(false);
  });

  it('takes the list off again by putting the words back in a plain paragraph', () => {
    const bullet = listElement(para, 'bullet');
    const plain = listElement(bullet, 'bullet');
    expect(plain.tag).toBe('p');
    expect(plain.style['list-style-type']).toBeUndefined();
    expect(plain.children).toEqual([{ text: 'Four bags' }]);
    expect(listElement(bullet, 'numbered').tag).toBe('ol');
  });
});

describe('italic and reset', () => {
  it('turns italic on and back off, one property each', () => {
    expect(italicSet({})).toEqual({ 'font-style': 'italic' });
    expect(isItalic({ 'font-style': 'italic' })).toBe(true);
    expect(italicSet({ 'font-style': 'italic' })).toEqual({ 'font-style': 'normal' });
  });

  it('clears the text choices made by hand, and no others', () => {
    const cleared = resetTextSet();
    expect(Object.keys(cleared).sort()).toEqual(['color', 'font-family', 'font-size', 'font-style', 'font-weight', 'line-height', 'text-align']);
    expect(Object.values(cleared).every((v) => v === '')).toBe(true);
  });
});
