import { describe, expect, it } from 'vitest';
import { applyOps } from '@/lib/codesign/ops';
import type { Board, Design, DesignElement, DesignNode, DesignOp } from '@/lib/codesign/types';
import { alignElementOps, distributeElementOps, duplicateElementOps, groupOps, offsetPasted, lockOps, orderOps, ungroupOps, type ArrangeItem } from './elementArrange';

const el = (id: string, children: DesignNode[] = [], style: Record<string, string> = {}, extra: Partial<DesignElement> = {}): DesignElement => ({ id, tag: 'div', style, children, ...extra });

function designOf(root: DesignElement): Design {
  const board: Board = { id: 'bd', name: 'Board', page: 'p1', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root };
  return { format: 1, id: 'd', title: 'T', revision: 0, pages: [{ id: 'p1', name: 'P' }], boards: [board], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 1, updatedAt: 1 };
}

/** The element tree as text, so a test reads the order at a glance: root[g[a,c],b]. */
const shape = (e: DesignElement): string => {
  const kids = e.children.filter((c): c is DesignElement => 'tag' in c);
  return kids.length ? `${e.id}[${kids.map(shape).join(',')}]` : e.id;
};

function apply(root: DesignElement, ops: DesignOp[]) {
  const out = applyOps(designOf(root), ops);
  if (!out.ok) throw new Error(`${out.why}: ${out.detail}`);
  return out.design.boards[0]!.root;
}

const board = (root: DesignElement): Board => ({ id: 'bd', name: 'Board', page: 'p1', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root });

describe('groupOps', () => {
  it('wraps the selected elements in one new group, at the place of the first, in document order', () => {
    const root = el('root', [el('a'), el('b'), el('c'), el('d')]);
    const after = apply(root, groupOps(board(root), ['c', 'a'], 'g'));
    expect(shape(after)).toBe('root[g[a,c],b,d]');
  });

  it('does nothing for one element, or for elements in different parents', () => {
    const root = el('root', [el('a'), el('box', [el('x')])]);
    expect(groupOps(board(root), ['a'], 'g')).toEqual([]);
    expect(groupOps(board(root), ['a', 'x'], 'g')).toEqual([]);
  });

  it('gives a group inside a row the row direction, so its children keep their order', () => {
    const root = el('root', [el('row', [el('a'), el('b')], { display: 'flex', 'flex-direction': 'row', gap: '8px' })]);
    const after = apply(root, groupOps(board(root), ['a', 'b'], 'g'));
    const row = after.children[0] as DesignElement;
    const group = row.children[0] as DesignElement;
    expect(group.style).toMatchObject({ display: 'flex', 'flex-direction': 'row', gap: '8px' });
    expect(shape(after)).toBe('root[row[g[a,b]]]');
  });
});

describe('ungroupOps', () => {
  it('moves the children of a group to its place and removes the group', () => {
    const root = el('root', [el('g', [el('a'), el('c')]), el('b')]);
    expect(shape(apply(root, ungroupOps(board(root), 'g')))).toBe('root[a,c,b]');
  });

  it('does nothing for an element with words in it, or for the board root', () => {
    const root = el('root', [el('p', [{ text: 'Hello' }]), el('g', [el('a')])]);
    expect(ungroupOps(board(root), 'p')).toEqual([]);
    expect(ungroupOps(board(root), 'root')).toEqual([]);
  });
});

describe('orderOps', () => {
  it('brings an element forward one place past the next sibling', () => {
    const root = el('root', [el('a'), el('b'), el('c')]);
    expect(shape(apply(root, orderOps(board(root), ['a'], 'forward')))).toBe('root[b,a,c]');
  });

  it('sends an element back one place', () => {
    const root = el('root', [el('a'), el('b'), el('c')]);
    expect(shape(apply(root, orderOps(board(root), ['c'], 'back')))).toBe('root[a,c,b]');
  });

  it('does nothing at the end it is already at', () => {
    const root = el('root', [el('a'), el('b')]);
    expect(orderOps(board(root), ['b'], 'forward')).toEqual([]);
    expect(orderOps(board(root), ['a'], 'back')).toEqual([]);
  });
});

describe('align and distribute elements', () => {
  const items = (): ArrangeItem[] => [
    { id: 'a', box: { x: 10, y: 0, w: 50, h: 20 }, style: {} },
    { id: 'b', box: { x: 40, y: 30, w: 50, h: 20 }, style: {} },
  ];

  it('aligns the left edges of free elements by moving each with a translate', () => {
    const root = el('root', [el('a'), el('b')]);
    const after = apply(root, alignElementOps('bd', items(), 'left'));
    expect((after.children[1] as DesignElement).style.transform).toBe('translate(-30px, 0px)');
    expect((after.children[0] as DesignElement).style.transform ?? '').toBe('');
  });

  it('moves an element in a row or column by a translate too, so the row keeps its place', () => {
    const row: ArrangeItem[] = [{ id: 'a', box: { x: 10, y: 0, w: 50, h: 20 }, style: {} }, { id: 'b', box: { x: 40, y: 0, w: 50, h: 20 }, style: {} }];
    const root = el('root', [el('a'), el('b')], { display: 'flex' });
    const after = apply(root, alignElementOps('bd', row, 'left'));
    expect((after.children[1] as DesignElement).style.transform).toBe('translate(-30px, 0px)');
    expect(shape(after)).toBe('root[a,b]');
  });

  it('does nothing when every element already sits on the edge', () => {
    const same: ArrangeItem[] = [{ id: 'a', box: { x: 10, y: 0, w: 50, h: 20 }, style: {} }, { id: 'b', box: { x: 10, y: 30, w: 50, h: 20 }, style: {} }];
    expect(alignElementOps('bd', same, 'left')).toEqual([]);
  });

  it('spaces three free elements evenly across', () => {
    const three: ArrangeItem[] = [
      { id: 'a', box: { x: 0, y: 0, w: 20, h: 20 }, style: {} },
      { id: 'b', box: { x: 10, y: 0, w: 20, h: 20 }, style: {} },
      { id: 'c', box: { x: 100, y: 0, w: 20, h: 20 }, style: {} },
    ];
    const root = el('root', [el('a'), el('b'), el('c')]);
    const after = apply(root, distributeElementOps('bd', three, 'x'));
    expect((after.children[1] as DesignElement).style.transform).toBe('translate(40px, 0px)');
  });
});

describe('lockOps and duplicateElementOps', () => {
  it('locks and unlocks the elements through the element properties', () => {
    const root = el('root', [el('a'), el('b', [], {}, { locked: true })]);
    const locked = apply(root, lockOps(board(root), ['a', 'b'], true));
    expect((locked.children[0] as DesignElement).locked).toBe(true);
    const unlocked = apply(locked, lockOps(board(locked), ['a', 'b'], false));
    expect((unlocked.children[1] as DesignElement).locked).toBe(false);
  });

  it('places a copy with new ids just after the original, offset when it is free', () => {
    const root = el('root', [el('a', [el('a1')]), el('b')]);
    let n = 0;
    const after = apply(root, duplicateElementOps(board(root), ['a'], () => `new${++n}`));
    expect(shape(after)).toBe('root[a[a1],new1[new2],b]');
    expect((after.children[1] as DesignElement).style.transform).toBe('translate(16px, 16px)');
  });
});

describe('offsetPasted', () => {
  const el = (style: Record<string, string>): DesignElement => ({ id: 'box', tag: 'div', style, children: [] });

  it('steps a pasted element away from the one it was copied from, each paste a further step', () => {
    const [once] = offsetPasted([el({ width: '40px' })], 16, null);
    expect(once!.style.transform).toBe('translate(16px, 16px)');
    const [twice] = offsetPasted([once!], 16, null);
    expect(twice!.style.transform).toBe('translate(32px, 32px)');
  });

  it('leaves an element in a flex or grid parent where the flow places it', () => {
    const parent = { id: 'row', tag: 'div', style: { display: 'flex' }, children: [] } as DesignElement;
    const [kept] = offsetPasted([el({ width: '40px' })], 16, parent);
    expect(kept!.style.transform).toBeUndefined();
  });

  it('steps an absolute element in a flex column root, which is not in the flow of that root', () => {
    const screen = { id: 'screen', tag: 'div', style: { display: 'flex', 'flex-direction': 'column' }, children: [] } as DesignElement;
    const [once] = offsetPasted([el({ position: 'absolute', left: '430px', top: '104px' })], 16, screen);
    expect(once!.style.transform).toBe('translate(16px, 16px)');
  });

});

describe('duplicateElementOps and a flex parent', () => {
  it('moves the copy of an absolute element in a flex column, so it is not drawn on the original', () => {
    const board = {
      id: 'b', name: 'B', x: 0, y: 0, w: 800, h: 600, kind: 'screen', page: 'p', root: {
        id: 'root', tag: 'div', style: { display: 'flex', 'flex-direction': 'column' }, children: [
          { id: 'abs', tag: 'div', style: { position: 'absolute', left: '430px', top: '104px', width: '120px', height: '80px' }, children: [] },
          { id: 'flow', tag: 'div', style: { width: '120px', height: '80px' }, children: [] },
        ],
      },
    } as unknown as Board;
    let n = 0;
    const ops = duplicateElementOps(board, ['abs', 'flow'], () => `c${++n}`);
    const copies = ops.map((o) => (o as { element: DesignElement }).element);
    const abs = copies.find((c) => c.style.left === '430px')!;
    const flow = copies.find((c) => c.style.left === undefined)!;
    expect(abs.style.transform).toBe('translate(16px, 16px)');
    expect(flow.style.transform).toBeUndefined();
  });
});
