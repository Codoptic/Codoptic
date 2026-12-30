import { describe, expect, it } from 'vitest';
import { readHtml, writeHtml } from '../../html';
import type { DesignElement, DesignNode } from '../../types';
import { frame, icon, ICON_NAMES, placeholder, ring, sparkline, STROKE, stripes, waveEdge, disc, block } from '../parts';
import { THEMES } from '../themes';
import type { Shape } from '../types';

const SHAPES: Shape[] = ['round', 'angular', 'ruled', 'playful'];

function walk(e: DesignNode, out: DesignElement[] = []): DesignElement[] {
  if ('children' in e) {
    out.push(e);
    for (const c of e.children) walk(c, out);
  }
  return out;
}

/** Every style value and attribute that names a colour. A colour must be a theme token, never a literal. */
function colourLiterals(e: DesignElement): string[] {
  const bad: string[] = [];
  for (const [k, v] of Object.entries(e.style)) {
    if (/colou?r|fill|stroke|background/.test(k) && /#|rgb|hsl/i.test(v)) bad.push(`${e.id}.${k}=${v}`);
  }
  return bad;
}

describe('themes name a shape language', () => {
  it('every theme has one of the four shapes, and the four are all used', () => {
    for (const t of THEMES) expect(SHAPES, t.id).toContain(t.shape);
    expect(new Set(THEMES.map((t) => t.shape))).toEqual(new Set(SHAPES));
  });
});

describe('drawing parts', () => {
  const theme = THEMES[0]!;

  it('every icon draws with the one shared stroke weight and a theme colour', () => {
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(16);
    for (const name of ICON_NAMES) {
      const svg = icon(`i-${name}`, name, { size: 24 });
      expect(svg.tag, name).toBe('svg');
      for (const e of walk(svg)) {
        if (e.id === svg.id) continue;
        expect(e.style['stroke-width'], `${name} ${e.id}`).toBe(String(STROKE));
        expect(e.style.stroke, `${name} ${e.id}`).toMatch(/^var\(--colour-[a-z0-9-]+\)$/);
      }
    }
  });

  it('an unknown icon name still draws an icon, so a model typo never breaks a board', () => {
    expect(icon('x', 'no-such-icon', { size: 24 }).tag).toBe('svg');
  });

  it('every part takes its colour from the theme, never a literal', () => {
    const parts: DesignElement[] = [
      icon('a', 'star', { size: 24, colourName: 'accent' }),
      block('b', '40px', '40px', 'accent2'),
      disc('c', 80, 'accent', 'left'),
      stripes('d', 200, 40, 'accent', 5),
      ring('e', 0.6, 120),
      sparkline('f', [1, 3, 2, 5], 120, 40),
      waveEdge('g', 400, 60, 'accent'),
      placeholder('h', 300, 200),
      frame('i', theme, 'arch', block('j', '100%', '100%'), 300),
    ];
    for (const p of parts) for (const e of walk(p)) expect(colourLiterals(e), e.id).toEqual([]);
  });

  it('every part writes to HTML and reads back with nothing dropped', () => {
    const parts: DesignElement[] = [
      icon('a', 'calendar', { size: 32 }), disc('c', 80, 'accent', 'top'), stripes('d', 200, 40, 'accent', 5),
      ring('e', 1, 120), ring('e2', 0, 120), sparkline('f', [4, 9, 6], 160, 48), waveEdge('g', 400, 60, 'accent2'),
      placeholder('h', 300, 200), frame('i', THEMES[1]!, 'circle', block('j', '100%', '100%'), 240),
    ];
    for (const p of parts) {
      const back = readHtml(writeHtml(p));
      expect(back.dropped.map((d) => d.what), p.id).toEqual([]);
    }
  });

  it('a ring is a track plus one arc, and an empty ring is only a track', () => {
    expect(ring('r', 0.5, 100).children.length).toBe(2);
    expect(ring('r', 0, 100).children.length).toBe(1);
  });

  it('a frame cuts to the shape language: a ruled theme gets a hairline, an angular one gets square corners', () => {
    const ruled = THEMES.find((t) => t.shape === 'ruled')!;
    const angular = THEMES.find((t) => t.shape === 'angular')!;
    expect(frame('f1', ruled, 'rect', block('x', '1px', '1px')).style.border).toMatch(/solid/);
    expect(frame('f2', angular, 'rect', block('x', '1px', '1px')).style['border-radius']).toBe('0');
  });

  it('a placeholder is a surface field with lines, never a plain grey box', () => {
    const p = placeholder('h', 300, 200);
    expect(p.tag).toBe('svg');
    expect(p.children.length).toBeGreaterThan(3);
  });
});
