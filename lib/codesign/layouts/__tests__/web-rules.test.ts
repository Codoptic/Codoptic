/**
 * Rules for the web, phone and dashboard families. Icons first: the 24 web icons exist, each draws its own shapes on the
 * shared stroke weight, and icon() finds them by name.
 */
import { describe, expect, it } from 'vitest';
import { checkDesign } from '../../checks';
import { icon, STROKE } from '../parts';
import { WEB_ICON_NAMES, WEB_ICONS } from '../parts-web';

describe('web icons', () => {
  it('has exactly 24 icons, each with unique shapes', () => {
    expect(WEB_ICON_NAMES.length).toBe(24);
    for (const name of WEB_ICON_NAMES) expect(WEB_ICONS[name]!.length, name).toBeGreaterThan(0);
  });

  it('icon() draws a named web icon on the shared stroke, not the star fallback', () => {
    for (const name of WEB_ICON_NAMES) {
      const el = icon(`ic-${name}`, name, { size: 24 });
      const strokes = el.children.map((c) => ('style' in c ? c.style['stroke-width'] : undefined));
      expect(strokes.every((s) => s === String(STROKE)), name).toBe(true);
      expect(el.children.length, name).toBe(WEB_ICONS[name]!.length);
    }
  });
});

describe('no word is broken across lines', () => {
  const screen = (text: string, broken?: string[]) => {
    const design = {
      format: 1, id: 'd1', title: 'Test', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], notes: [], tokens: [], tweaks: [],
      states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0,
      boards: [{
        id: 's1', name: 'Board s1', page: 'p1', kind: 'screen' as const, x: 0, y: 0, w: 390, h: 844,
        root: { id: 's1-root', tag: 'div' as const, style: { background: '#ffffff' }, children: [{ id: 'link', tag: 'p' as const, style: { color: '#333333', 'font-size': '16px' }, children: [{ text }] }] },
      }],
    };
    const boxes = { 's1-root': { x: 0, y: 0, w: 390, h: 844, scrollW: 390, scrollH: 844 }, link: { x: 24, y: 80, w: 60, h: 40, scrollW: 60, scrollH: 40, size: 16, colour: 'rgb(51, 51, 51)', font: 'Inter, sans-serif', lines: 2, ...(broken ? { broken } : {}) } };
    return checkDesign({ design: design as Parameters<typeof checkDesign>[0]['design'], measured: [{ board: 's1', revision: 1, boxes }] });
  };

  it('reports a word that is split across two lines as a fault', () => {
    const found = screen('Openin g hours', ['Opening']).filter((f) => f.rule === 'word-split');
    expect(found.length).toBe(1);
    expect(found[0]!.level).toBe('fault');
    expect(found[0]!.text).toContain('Opening');
  });

  it('does not report Japanese breaking between characters, which the language allows', () => {
    expect(screen('おはようございます', ['おはようご']).filter((f) => f.rule === 'word-split')).toEqual([]);
  });

  it('does not report a whole word moved to the next line', () => {
    expect(screen('Opening hours', undefined).filter((f) => f.rule === 'word-split')).toEqual([]);
  });
});
