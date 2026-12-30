import { describe, expect, it } from 'vitest';
import { applyOps } from '@/lib/codesign/ops';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import type { Design, DesignElement } from '@/lib/codesign/types';
import { excerpt, findMatches, replaceOps } from './findReplace';

function design(): Design {
  return buildSample(SAMPLES[1]!).design;
}

function textOf(d: Design, id: string): string | undefined {
  const walk = (el: DesignElement): DesignElement | undefined => {
    if (el.id === id) return el;
    for (const c of el.children) if ('tag' in c) { const h = walk(c); if (h) return h; }
    return undefined;
  };
  for (const b of d.boards) { const h = walk(b.root); if (h) return h.children.every((c) => !('tag' in c)) ? h.children.map((c) => ('text' in c ? c.text : '')).join('') : undefined; }
  return undefined;
}

describe('findMatches', () => {
  it('finds words in text across every board, ignoring case by default', () => {
    const d = design();
    const hits = findMatches(d, { kind: 'text', query: 'BAKERY', replacement: 'Bakehouse', matchCase: false });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => /bakehouse/i.test(h.after))).toBe(true);
  });

  it('respects match case', () => {
    const d = design();
    expect(findMatches(d, { kind: 'text', query: 'BAKERY', replacement: 'x', matchCase: true })).toEqual([]);
  });

  it('finds colour values in styles and in colour tokens', () => {
    const d = design();
    const hits = findMatches(d, { kind: 'colour', query: '#c6f432', replacement: '#ff0000', matchCase: false });
    expect(hits.some((h) => h.token === 'colour-accent')).toBe(true);
    // A literal colour in an element style, set here so the test does not depend on the sample's values.
    const board = d.boards[0]!;
    const el = board.root.children.find((c): c is DesignElement => 'tag' in c)!;
    const lit: Design = { ...d, boards: [{ ...board, root: { ...board.root, children: board.root.children.map((c) => (c === el ? { ...el, style: { ...el.style, color: '#123456' } } : c)) } }, ...d.boards.slice(1)] };
    const styleHits = findMatches(lit, { kind: 'colour', query: '#123456', replacement: '#abcdef', matchCase: false });
    expect(styleHits.length).toBe(1);
    expect(styleHits[0]!.prop).toBe('color');
    expect(styleHits[0]!.after).toBe('#abcdef');
  });

  it('finds a font by name in styles and in font tokens, and matches only the font name', () => {
    const d = design();
    const board = d.boards[0]!;
    const el = board.root.children.find((c): c is DesignElement => 'tag' in c)!;
    const lit: Design = { ...d, boards: [{ ...board, root: { ...board.root, children: board.root.children.map((c) => (c === el ? { ...el, style: { ...el.style, 'font-family': 'Courier New, monospace' } } : c)) } }, ...d.boards.slice(1)] };
    const hits = findMatches(lit, { kind: 'font', query: 'courier', replacement: 'Georgia', matchCase: false });
    expect(hits.some((h) => h.prop === 'font-family' && h.before.includes('Courier'))).toBe(true);
    expect(hits.some((h) => h.token && h.token.startsWith('font'))).toBe(true);
    // A colour token is never a font match, even when its value looks like a name.
    expect(findMatches(lit, { kind: 'font', query: 'Tidewater', replacement: 'x', matchCase: false }).length).toBe(0);
  });

  it('returns nothing for an empty search', () => {
    expect(findMatches(design(), { kind: 'text', query: '', replacement: 'x', matchCase: false })).toEqual([]);
  });
});

describe('replaceOps', () => {
  it('makes operations that the design accepts, and that change the words', () => {
    const d = design();
    const hits = findMatches(d, { kind: 'text', query: 'bakery', replacement: 'bakehouse', matchCase: false });
    const { ops, count, skipped } = replaceOps(d, hits);
    expect(count).toBe(hits.length);
    expect(skipped).toBe(0);
    const out = applyOps(d, ops);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const first = hits[0]!;
    expect(textOf(out.design, first.element!)).toBe(first.after);
  });

  it('replaces a colour token value, so every board changes at once', () => {
    const d = design();
    const hits = findMatches(d, { kind: 'colour', query: '#c6f432', replacement: '#ff0000', matchCase: false }).filter((h) => h.token);
    const out = applyOps(d, replaceOps(d, hits).ops);
    expect(out.ok && out.design.tokens.find((t) => t.name === 'colour-accent')?.value).toBe('#ff0000');
  });

  it('skips locked elements and says how many', () => {
    const d = design();
    const hits = findMatches(d, { kind: 'text', query: 'bakery', replacement: 'x', matchCase: false });
    const locked = hits.map((h) => ({ ...h, locked: true }));
    const r = replaceOps(d, locked);
    expect(r.ops).toEqual([]);
    expect(r.skipped).toBe(locked.length);
  });

  it('puts all the changes in one list, so they can be one History step', () => {
    const d = design();
    const hits = findMatches(d, { kind: 'colour', query: '#c6f432', replacement: '#ff0000', matchCase: false });
    const r = replaceOps(d, hits);
    expect(r.ops.length).toBeGreaterThan(0);
    expect(applyOps(d, r.ops).ok).toBe(true);
  });
});

describe('excerpt', () => {
  it('shows the words round the match, starting and ending on whole words, and only the found word is marked', () => {
    const ex = excerpt('The first bakery I have used that tells me the time it was baked.', 'time', false, 24);
    expect(ex).not.toBeNull();
    expect(ex!.hit).toBe('time');
    expect(ex!.pre).toBe('…used that tells me the ');
    expect(ex!.post).toBe(' it was baked.');
  });

  it('keeps the found word in its own case, and adds no ellipsis when the match is at the start', () => {
    const ex = excerpt('Bakery Lane, 14 Harbour Lane', 'bakery', false);
    expect(ex).toEqual({ pre: '', hit: 'Bakery', post: ' Lane, 14 Harbour Lane' });
  });

  it('returns nothing when the words are not there', () => {
    expect(excerpt('Tidewater', 'bakery', false)).toBeNull();
  });
});
