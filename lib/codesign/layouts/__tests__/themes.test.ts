import { describe, expect, it } from 'vitest';
import { contrastRatio, parseColour } from '../../checks/colour';
import { THEMES } from '../themes';
import type { Theme } from '../types';

const AA_TEXT = 4.5;
const GRAPHIC = 3;

function ratio(a: string, b: string): number {
  const x = parseColour(a);
  const y = parseColour(b);
  if (!x || !y) throw new Error(`Not a colour: ${a} or ${b}`);
  return contrastRatio(x, y);
}

/** Every pair a layout may put words on, and the colour they sit on. */
function textPairs(t: Theme): Array<[string, string, string]> {
  const c = t.colours;
  return [
    ['ink on paper', c.ink, c.paper],
    ['ink on surface', c.ink, c.surface],
    ['muted on paper', c.muted, c.paper],
    ['muted on surface', c.muted, c.surface],
    ['accent on paper', c.accent, c.paper],
    ['accent on surface', c.accent, c.surface],
    ['accent2 on paper', c.accent2, c.paper],
    ['accent2 on surface', c.accent2, c.surface],
    ['on accent', c.onAccent, c.accent],
    ['on accent2', c.onAccent2, c.accent2],
    ['on accent3', c.onAccent3, c.accent3],
  ];
}

describe('themes', () => {
  it('there are at least twelve, with unique ids and both light and dark ones', () => {
    expect(THEMES.length).toBeGreaterThanOrEqual(12);
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
    expect(THEMES.some((t) => t.mode === 'dark')).toBe(true);
    expect(THEMES.some((t) => t.mode === 'light')).toBe(true);
  });

  for (const t of THEMES) {
    describe(t.id, () => {
      it('every text and background pair passes WCAG AA (4.5:1)', () => {
        const failures = textPairs(t)
          .map(([label, fg, bg]) => ({ label, r: ratio(fg, bg) }))
          .filter((p) => p.r < AA_TEXT)
          .map((p) => `${p.label} ${p.r.toFixed(2)}`);
        expect(failures).toEqual([]);
      });

      it('six chart colours, each at least 3:1 against the paper', () => {
        expect(t.colours.chart).toHaveLength(6);
        const weak = t.colours.chart.filter((c) => ratio(c, t.colours.paper) < GRAPHIC);
        expect(weak).toEqual([]);
      });

      it('the mode matches the paper: dark paper, light ink (and the reverse)', () => {
        const lum = (hex: string) => parseColour(hex)!.reduce((s, v) => s + v, 0) / 3;
        if (t.mode === 'dark') expect(lum(t.colours.paper)).toBeLessThan(lum(t.colours.ink));
        else expect(lum(t.colours.paper)).toBeGreaterThan(lum(t.colours.ink));
      });

      it('uses at most two families: a display and a body stack, each starting with its first choice', () => {
        expect(t.fonts.display).toMatch(/^"?[A-Za-z0-9 ]+"?,/);
        expect(t.fonts.body).toMatch(/^"?[A-Za-z0-9 ]+"?,/);
        expect(t.fonts.mono).toMatch(/monospace$/);
      });

      it('a complete radius and weight set', () => {
        expect(Object.keys(t.radius).sort()).toEqual(['lg', 'md', 'pill', 'sm']);
        expect(t.weight.hairline).toBeGreaterThan(0);
        expect(t.weight.heavy).toBeGreaterThan(t.weight.rule);
      });
    });
  }
});
