import { describe, expect, it } from 'vitest';
import { cssHidden } from '@/lib/share/snapshot';

const BOX = { w: 1440, h: 900 };

describe('F4 text hidden by CSS is left out of the copy: the eight methods the attack used', () => {
  const hidden: Array<[string, Record<string, string>]> = [
    ['colour rgba(0,0,0,0)', { color: 'rgba(0,0,0,0)' }],
    ['-webkit-text-fill-color transparent', { '-webkit-text-fill-color': 'transparent' }],
    ['clip-path inset(100%)', { 'clip-path': 'inset(100%)' }],
    ['text-indent -9999px', { 'text-indent': '-9999px' }],
    ['max-height 0 with overflow hidden', { 'max-height': '0', overflow: 'hidden' }],
    ['transform scale(0)', { transform: 'scale(0)' }],
    ['width and height 0 with overflow hidden', { width: '0', height: '0', overflow: 'hidden' }],
    ['filter opacity(0)', { filter: 'opacity(0)' }],
  ];
  for (const [label, style] of hidden) {
    it(`${label} is judged hidden`, () => {
      expect(cssHidden(style, BOX)).toBe(true);
    });
  }

  it('the six methods already handled stay handled', () => {
    expect(cssHidden({ display: 'none' }, BOX)).toBe(true);
    expect(cssHidden({ visibility: 'hidden' }, BOX)).toBe(true);
    expect(cssHidden({ opacity: '0' }, BOX)).toBe(true);
    expect(cssHidden({ color: 'transparent' }, BOX)).toBe(true);
    expect(cssHidden({ 'font-size': '0' }, BOX)).toBe(true);
    expect(cssHidden({ position: 'absolute', left: '-2000px', top: '10px', width: '100px', height: '20px' }, BOX)).toBe(true);
  });

  it('ordinary styles keep their text (menus, tabs, small indents, half-clipped corners)', () => {
    expect(cssHidden({ color: 'rgba(0,0,0,0.6)' }, BOX)).toBe(false);
    expect(cssHidden({ color: '#1a1a1a', '-webkit-text-fill-color': 'currentcolor' }, BOX)).toBe(false);
    expect(cssHidden({ 'clip-path': 'inset(0 50% 0 0)' }, BOX)).toBe(false);
    expect(cssHidden({ 'clip-path': 'inset(10%)' }, BOX)).toBe(false);
    expect(cssHidden({ 'text-indent': '-20px' }, BOX)).toBe(false);
    expect(cssHidden({ 'max-height': '0', overflow: 'visible' }, BOX)).toBe(false);
    expect(cssHidden({ transform: 'scale(1.2)' }, BOX)).toBe(false);
    expect(cssHidden({ width: '0', height: '40px' }, BOX)).toBe(false);
    expect(cssHidden({ filter: 'opacity(0.5)' }, BOX)).toBe(false);
  });
});
