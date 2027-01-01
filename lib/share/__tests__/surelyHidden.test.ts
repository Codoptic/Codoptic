import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@/lib/codesign/types';
import { surelyHidden } from '../snapshot';

const BOX = { w: 400, h: 300 };
const el = (style: Record<string, string>, children: DesignElement['children'] = []): DesignElement => ({ id: 'x', tag: 'div', style, children });

/**
 * Only what nothing inside can undo is dropped before the browser check: the browser check judges every other hidden text
 * from its picture (V11 round six, point 1).
 */
describe('the static drop keeps a text that the picture may still show', () => {
  it('drops display none, opacity 0, a filter or scale of nothing, a clip that cuts it away', () => {
    expect(surelyHidden(el({ display: 'none' }), BOX, false)).toBe(true);
    expect(surelyHidden(el({ opacity: '0' }), BOX, false)).toBe(true);
    expect(surelyHidden(el({ filter: 'opacity(0)' }), BOX, false)).toBe(true);
    expect(surelyHidden(el({ transform: 'scale(0)' }), BOX, false)).toBe(true);
    expect(surelyHidden(el({ 'clip-path': 'inset(100%)' }), BOX, false)).toBe(true);
  });

  it('drops visibility hidden only when no part of it makes itself visible', () => {
    expect(surelyHidden(el({ visibility: 'hidden' }), BOX, false)).toBe(true);
    const back = el({ visibility: 'hidden' }, [{ id: 'y', tag: 'span', style: { visibility: 'visible' }, children: [{ text: 'SHOWN' }] }]);
    expect(surelyHidden(back, BOX, false)).toBe(false);
  });

  it('drops a box placed wholly off the frame sideways, but not one inside a scrolling part', () => {
    const far = { position: 'absolute', left: '5000px', top: '10px', width: '100px', height: '20px' };
    expect(surelyHidden(el(far), BOX, false)).toBe(true);
    expect(surelyHidden(el(far), BOX, true)).toBe(false);
  });

  it('keeps a colour, fill, font or text-indent that a child may set, a gradient text and an off-frame box below the frame', () => {
    expect(surelyHidden(el({ color: 'transparent' }), BOX, false)).toBe(false);
    expect(surelyHidden(el({ '-webkit-text-fill-color': 'transparent' }), BOX, false)).toBe(false);
    expect(surelyHidden(el({ 'font-size': '0' }), BOX, false)).toBe(false);
    expect(surelyHidden(el({ 'text-indent': '-9999px' }), BOX, false)).toBe(false);
    expect(surelyHidden(el({ position: 'absolute', left: '10px', top: '900px', width: '100px', height: '20px' }), BOX, false)).toBe(false);
  });
});
