import { describe, expect, it } from 'vitest';
import { applyOps } from '../ops';
import type { DesignOp } from '../types';
import type { Design, DesignElement } from '../types';

const node = (id: string, tag: DesignElement['tag'], children: DesignElement['children'] = []): DesignElement => ({ id, tag, style: {}, children });
const baseDesign = (): Design => ({
  format: 1, id: 'd-test', title: 'T', revision: 0, pages: [{ id: 'p1', name: 'Page 1' }],
  boards: [{ id: 'b1', name: 'B1', page: 'p1', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root: node('root', 'div', [node('box', 'div', [node('a', 'span', [{ text: 'A' }] as never)])]) }],
  notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 1, updatedAt: 1,
});

/** What reaches the server: every change is sent as JSON and read back, as the route does. */
const sent = (ops: DesignOp[]): DesignOp[] => JSON.parse(JSON.stringify(ops)) as DesignOp[];

describe('removing a show-only-when rule or a press', () => {
  it('takes the rule away when sent as null, and the reload keeps it gone', () => {
    const set = applyOps(baseDesign(), sent([{ op: 'props', board: 'b1', id: 'a', set: { when: { state: 'tab', is: 'prices' } } }]));
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    const gone = applyOps(set.design, sent([{ op: 'props', board: 'b1', id: 'a', set: { when: null } }]));
    expect(gone.ok).toBe(true);
    if (!gone.ok) return;
    const reread = JSON.parse(JSON.stringify(gone.design)) as typeof gone.design;
    const a = reread.boards[0]!.root.children.flatMap((c) => ('tag' in c ? [c] : [])).find((c) => c.id === 'box')!.children.find((c) => 'tag' in c && c.id === 'a') as { when?: unknown };
    expect(a.when).toBeUndefined();
  });

  it('brings the rule back when the removal is undone', () => {
    const rule = { state: 'tab', is: 'prices' };
    const set = applyOps(baseDesign(), sent([{ op: 'props', board: 'b1', id: 'a', set: { when: rule } }]));
    if (!set.ok) throw new Error('setup');
    const gone = applyOps(set.design, sent([{ op: 'props', board: 'b1', id: 'a', set: { when: null } }]));
    if (!gone.ok) throw new Error('removal');
    const back = applyOps(gone.design, gone.undo, { undo: true });
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const a = back.design.boards[0]!.root.children.flatMap((c) => ('tag' in c ? [c] : [])).find((c) => c.id === 'box')!.children.find((c) => 'tag' in c && c.id === 'a') as { when?: unknown };
    expect(a.when).toEqual(rule);
  });

  it('refuses a null for any other property', () => {
    const r = applyOps(baseDesign(), sent([{ op: 'props', board: 'b1', id: 'a', set: { name: null } as never }]));
    expect(r.ok).toBe(false);
  });
});
