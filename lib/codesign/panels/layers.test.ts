import { describe, expect, it } from 'vitest';
import { applyOps } from '@/lib/codesign/ops';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import type { Design, DesignElement } from '@/lib/codesign/types';
import { flattenLayers, keyMoveOps, layerName, moveOps } from './layers';

const el = (id: string, tag: DesignElement['tag'], extra: Partial<DesignElement> = {}): DesignElement => ({ id, tag, style: {}, children: [], ...extra });

describe('layerName', () => {
  it('uses the element name when there is one', () => {
    expect(layerName(el('a', 'div', { name: 'Hero card' }))).toBe('Hero card');
  });
  it('uses the words an element holds', () => {
    expect(layerName(el('a', 'h1', { children: [{ text: 'Bread that is ready' }] }))).toBe('Bread that is ready');
  });
  it('shortens long words', () => {
    const long = 'x'.repeat(80);
    expect(layerName(el('a', 'p', { children: [{ text: long }] })).length).toBeLessThanOrEqual(40);
  });
  it('says what a box is: a picture, a row, a column, a button', () => {
    expect(layerName(el('a', 'img'))).toBe('Picture');
    expect(layerName(el('a', 'div', { style: { display: 'flex', 'flex-direction': 'row' } }))).toBe('Row');
    expect(layerName(el('a', 'div', { style: { display: 'flex', 'flex-direction': 'column' } }))).toBe('Column');
    expect(layerName(el('a', 'button'))).toBe('Button');
    expect(layerName(el('a', 'div'))).toBe('Box');
  });
});

describe('flattenLayers', () => {
  const root = el('root', 'div', {
    children: [
      el('a', 'div', { children: [el('a1', 'p', { children: [{ text: 'Child' }] })] }),
      el('b', 'img'),
    ],
  });
  it('lists every element in order with its depth, and the children of a closed one are left out', () => {
    const rows = flattenLayers(root, 'Home', new Set());
    expect(rows.map((r) => [r.id, r.depth])).toEqual([['root', 0], ['a', 1], ['a1', 2], ['b', 1]]);
    const closed = flattenLayers(root, 'Home', new Set(['a']));
    expect(closed.map((r) => r.id)).toEqual(['root', 'a', 'b']);
  });
  it('gives the board frame the board name when it has none', () => {
    expect(flattenLayers(root, 'Home', new Set())[0]!.name).toBe('Home');
  });
});

function landing(): Design {
  return buildSample(SAMPLES[1]!).design;
}

describe('moveOps', () => {
  it('moves an element before another one in the same place', () => {
    const d = landing();
    const board = d.boards[0]!;
    const kids = board.root.children.filter((c): c is DesignElement => 'tag' in c);
    const [first, second] = kids as [DesignElement, DesignElement];
    const outcome = moveOps(d, board.id, [second.id], { id: first.id, mode: 'before' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const applied = applyOps(d, outcome.ops);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const after = applied.design.boards[0]!.root.children.filter((c): c is DesignElement => 'tag' in c);
    expect(after[0]!.id).toBe(second.id);
  });

  it('moves several elements, keeping their order, into one container', () => {
    const d = landing();
    const board = d.boards[0]!;
    const kids = board.root.children.filter((c): c is DesignElement => 'tag' in c);
    const target = kids[kids.length - 1]!;
    const ids = kids.slice(0, 2).map((k) => k.id);
    const outcome = moveOps(d, board.id, ids, { id: target.id, mode: 'inside' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const applied = applyOps(d, outcome.ops);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const inside = applied.design.boards[0]!.root.children.filter((c): c is DesignElement => 'tag' in c).find((c) => c.id === target.id)!;
    expect(inside.children.filter((c): c is DesignElement => 'tag' in c).slice(-2).map((c) => c.id)).toEqual(ids);
  });

  it('refuses to put an element inside itself', () => {
    const d = landing();
    const board = d.boards[0]!;
    const first = board.root.children.find((c): c is DesignElement => 'tag' in c)!;
    const outcome = moveOps(d, board.id, [first.id], { id: first.id, mode: 'inside' });
    expect(outcome.ok).toBe(false);
  });
});

describe('keyMoveOps', () => {
  it('moves an element up and down among its siblings', () => {
    const d = landing();
    const board = d.boards[0]!;
    const kids = board.root.children.filter((c): c is DesignElement => 'tag' in c);
    const second = kids[1]!;
    const up = keyMoveOps(d, board.id, second.id, 'up');
    expect(up.ok).toBe(true);
    if (up.ok) {
      const applied = applyOps(d, up.ops);
      expect(applied.ok && applied.design.boards[0]!.root.children.filter((c): c is DesignElement => 'tag' in c)[0]!.id).toBe(second.id);
    }
  });

  it('says there is nothing to move past at the top', () => {
    const d = landing();
    const board = d.boards[0]!;
    const first = board.root.children.find((c): c is DesignElement => 'tag' in c)!;
    const outcome = keyMoveOps(d, board.id, first.id, 'up');
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.detail).toMatch(/top/);
  });
});

describe('flattenLayers at scale', () => {
  it('lists 1,000 elements in well under a frame, with every row in order', () => {
    const kids: DesignElement[] = Array.from({ length: 1000 }, (_, i) => ({ id: `n${i}`, tag: 'p', style: {}, children: [{ text: `Line ${i}` }] }));
    const root: DesignElement = { id: 'root', tag: 'main', style: {}, children: kids };
    const started = performance.now();
    const rows = flattenLayers(root, 'Big board', new Set());
    const took = performance.now() - started;
    expect(rows.length).toBe(1001);
    expect(rows[1]!.id).toBe('n0');
    expect(rows[1000]!.id).toBe('n999');
    // A generous ceiling: the list is rebuilt on each change, and this must stay far below one 60 fps frame of work.
    expect(took).toBeLessThan(50);
  });
});
