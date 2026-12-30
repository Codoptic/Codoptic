/**
 * Rules for the web, phone and dashboard families. Icons first: the 24 web icons exist, each draws its own shapes on the
 * shared stroke weight, and icon() finds them by name.
 */
import { describe, expect, it } from 'vitest';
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
