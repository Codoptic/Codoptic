import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@/lib/codesign/types';
import { editingLook } from './textEditLook';

const h1 = { id: 'title', tag: 'h1', style: { 'font-size': '28px', 'line-height': '1.2', 'text-align': 'center' }, children: [{ text: 'Coffee' }] } as unknown as DesignElement;
const box = { w: 300, h: 40, size: 28, colour: 'rgb(17, 17, 17)', font: 'Georgia, serif', behind: 'rgb(255, 255, 255)' };

describe('editingLook', () => {
  it('keeps the words where they are drawn: own family, size at this zoom, colour and line height', () => {
    const look = editingLook(h1, box, 0.5);
    expect(look.fontFamily).toBe('Georgia, serif');
    expect(look.fontSize).toBe('14px');
    expect(look.color).toBe('rgb(17, 17, 17)');
    expect(look.lineHeight).toBe('1.2');
    expect(look.textAlign).toBe('center');
  });

  it('a heading is bold unless the element says otherwise, as the board draws it', () => {
    expect(editingLook(h1, box, 1).fontWeight).toBe('700');
    const plain = { ...h1, style: { ...h1.style, 'font-weight': '400' } } as unknown as DesignElement;
    expect(editingLook(plain, box, 1).fontWeight).toBe('400');
  });

  it('sits on the board\'s own background, so the drawn words underneath do not show through', () => {
    expect(editingLook(h1, box, 1).background).toBe('rgb(255, 255, 255)');
  });

  it('never takes the app theme: no theme colours, the words keep their own', () => {
    const look = editingLook(h1, box, 1);
    expect(JSON.stringify(look)).not.toMatch(/ink|accent|var\(--/);
    expect(look.whiteSpace).toBe('pre-wrap');
  });
});
