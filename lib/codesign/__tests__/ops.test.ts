import { describe, expect, it } from 'vitest';
import { applyOps, LIMITS, touches, usesOf } from '../ops';
import type { Board, Design, DesignElement, DesignOp } from '../types';

const el = (id: string, tag: DesignElement['tag'], children: DesignElement['children'] = [], extra: Partial<DesignElement> = {}): DesignElement => ({
  id,
  tag,
  style: {},
  children,
  ...extra,
});

function board(id: string, root: DesignElement, extra: Partial<Board> = {}): Board {
  return { id, name: id.toUpperCase(), page: 'p1', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root, ...extra };
}

export function baseDesign(): Design {
  return {
    format: 1,
    id: 'd-test',
    title: 'Test design',
    revision: 0,
    pages: [{ id: 'p1', name: 'Page 1' }],
    boards: [
      board('b1', el('root', 'div', [el('title', 'h1', [{ text: 'Hello' }], { style: { color: 'red' } }), el('box', 'div', [el('a', 'span', [{ text: 'A' }]), el('b', 'span', [{ text: 'B' }])])])),
      board('b2', el('r2', 'div', [el('tile', 'p', [{ text: 'Tile' }])]), { x: 500, kind: 'slide' }),
    ],
    notes: [{ id: 'n1', page: 'p1', kind: 'sticky', x: 1, y: 2, w: 100, h: 80, text: 'Check the title', colour: 'yellow' }],
    tokens: [{ name: 'colour-accent', value: '#1f3fe0', kind: 'colour' }],
    tweaks: [],
    states: {},
    components: [],
    comments: [],
    assets: {},
    createdAt: 1,
    updatedAt: 1,
  };
}

const snapshot = (d: Design) => JSON.stringify(d);

describe('applyOps: basic changes', () => {
  it('applies a style change and leaves the input untouched', () => {
    const d = baseDesign();
    const before = snapshot(d);
    const r = applyOps(d, [{ op: 'style', board: 'b1', id: 'title', set: { color: 'var(--colour-accent)', 'font-size': '32px' } }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.design.boards[0]!.root.children[0]).toMatchObject({ style: { color: 'var(--colour-accent)', 'font-size': '32px' } });
    expect(snapshot(d)).toBe(before);
    // Structure nothing touched is shared with the input.
    expect(r.design.boards[1]).toBe(d.boards[1]);
    expect(r.design.notes).toBe(d.notes);
  });

  it('an empty style value removes the property', () => {
    const r = applyOps(baseDesign(), [{ op: 'style', board: 'b1', id: 'title', set: { color: '' } }]);
    expect(r.ok && r.design.boards[0]!.root.children[0]).toMatchObject({ style: {} });
  });

  it('changes words, keeping the element children', () => {
    const d = baseDesign();
    const r = applyOps(d, [{ op: 'text', board: 'b1', id: 'box', text: 'Words' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const box = r.design.boards[0]!.root.children[1] as DesignElement;
    expect(box.children[0]).toEqual({ text: 'Words' });
    expect(box.children.slice(1)).toHaveLength(2);
  });

  it('refuses an unknown element as gone, naming the board', () => {
    const r = applyOps(baseDesign(), [{ op: 'style', board: 'b1', id: 'nope', set: { color: 'red' } }]);
    expect(r).toMatchObject({ ok: false, why: 'gone' });
    expect(r.ok === false && r.detail).toMatch(/no element "nope" on board "B1"/);
  });

  it('refuses an unknown board as gone', () => {
    const r = applyOps(baseDesign(), [{ op: 'text', board: 'zz', id: 'title', text: 'x' }]);
    expect(r).toMatchObject({ ok: false, why: 'gone' });
  });

  it('refuses a style that is not allowed, with a plain reason', () => {
    const r = applyOps(baseDesign(), [{ op: 'style', board: 'b1', id: 'title', set: { background: 'url(https://example.com/x.png)' } }]);
    expect(r).toMatchObject({ ok: false, why: 'invalid' });
    expect(r.ok === false && r.detail).toMatch(/Outside addresses/);
  });

  it('says to use the CSS name with dashes when a style is written in camel case', () => {
    const r = applyOps(baseDesign(), [{ op: 'style', board: 'b1', id: 'title', set: { fontSize: '40px' } }]);
    expect(r).toMatchObject({ ok: false, why: 'invalid' });
    expect(r.ok === false && r.detail).toMatch(/font-size/);
  });

  it('refuses an event attribute and a link to outside', () => {
    expect(applyOps(baseDesign(), [{ op: 'attrs', board: 'b1', id: 'title', set: { onclick: 'x()' } }])).toMatchObject({ ok: false, why: 'invalid' });
    expect(applyOps(baseDesign(), [{ op: 'attrs', board: 'b1', id: 'a', set: { href: 'https://example.com' } }])).toMatchObject({ ok: false, why: 'invalid' });
  });
});

describe('applyOps: locks', () => {
  const locked = (): Design => {
    const d = baseDesign();
    d.boards[0]!.root.children[0] = { ...(d.boards[0]!.root.children[0] as DesignElement), locked: true };
    return d;
  };

  it('a locked element cannot be moved, replaced or removed, but its words and colours can change', () => {
    const d = locked();
    expect(applyOps(d, [{ op: 'remove', board: 'b1', id: 'title' }])).toMatchObject({ ok: false, why: 'locked' });
    expect(applyOps(d, [{ op: 'move', board: 'b1', id: 'title', at: { parent: 'box' } }])).toMatchObject({ ok: false, why: 'locked' });
    expect(applyOps(d, [{ op: 'text', board: 'b1', id: 'title', text: 'New' }]).ok).toBe(true);
    expect(applyOps(d, [{ op: 'style', board: 'b1', id: 'title', set: { color: 'blue' } }]).ok).toBe(true);
  });

  it('unlocking a locked element is allowed', () => {
    const r = applyOps(locked(), [{ op: 'props', board: 'b1', id: 'title', set: { locked: false } }]);
    expect(r.ok).toBe(true);
  });

  it('a locked board cannot move, resize or be removed, but its name can change', () => {
    const d = baseDesign();
    d.boards[1] = { ...d.boards[1]!, locked: true };
    expect(applyOps(d, [{ op: 'board.set', board: 'b2', set: { x: 9 } }])).toMatchObject({ ok: false, why: 'locked' });
    expect(applyOps(d, [{ op: 'board.set', board: 'b2', set: { w: 9 } }])).toMatchObject({ ok: false, why: 'locked' });
    expect(applyOps(d, [{ op: 'board.remove', board: 'b2' }])).toMatchObject({ ok: false, why: 'locked' });
    expect(applyOps(d, [{ op: 'board.set', board: 'b2', set: { name: 'Renamed' } }]).ok).toBe(true);
  });

  it('a board change that is refused leaves every other change in the list unapplied', () => {
    const d = baseDesign();
    const before = snapshot(d);
    const r = applyOps(d, [
      { op: 'text', board: 'b1', id: 'title', text: 'Changed' },
      { op: 'remove', board: 'b1', id: 'missing' },
    ]);
    expect(r).toMatchObject({ ok: false, why: 'gone' });
    expect(snapshot(d)).toBe(before);
  });
});

describe('applyOps: structure', () => {
  it('refuses a move into the element’s own children', () => {
    const r = applyOps(baseDesign(), [{ op: 'move', board: 'b1', id: 'box', at: { parent: 'a' } }]);
    expect(r).toMatchObject({ ok: false, why: 'invalid' });
    expect(r.ok === false && r.detail).toMatch(/into itself/);
  });

  it('moves an element and records the way back', () => {
    const d = baseDesign();
    const r = applyOps(d, [{ op: 'move', board: 'b1', id: 'a', at: { parent: 'root', index: 0 } }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const root = r.design.boards[0]!.root;
    expect(root.children[0]).toMatchObject({ id: 'a' });
    expect(r.undo).toEqual([{ op: 'move', board: 'b1', id: 'a', at: { parent: 'box', index: 0 } }]);
  });

  it('a board root cannot be moved or removed alone', () => {
    expect(applyOps(baseDesign(), [{ op: 'remove', board: 'b1', id: 'root' }])).toMatchObject({ ok: false, why: 'invalid' });
  });

  it('insert gives fresh ids where they collide and records the id it used', () => {
    const r = applyOps(baseDesign(), [{ op: 'insert', board: 'b1', at: { parent: 'root' }, element: el('a', 'span', [{ text: 'Again' }]) }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const applied = r.applied[0] as Extract<DesignOp, { op: 'insert' }>;
    expect(applied.element.id).toBe('a-2');
    expect(r.undo).toEqual([{ op: 'remove', board: 'b1', id: 'a-2' }]);
  });

  it('replace keeps the id of the element it replaces', () => {
    const r = applyOps(baseDesign(), [{ op: 'replace', board: 'b1', id: 'title', element: el('other', 'h2') }]);
    expect(r).toMatchObject({ ok: false, why: 'invalid' });
  });

  it('refuses more elements on one board than the limit, with a plain reason', () => {
    const many = Array.from({ length: LIMITS.elementsPerBoard }, (_, i) => el(`s${i}`, 'span'));
    const r = applyOps(baseDesign(), [{ op: 'insert', board: 'b1', at: { parent: 'root' }, element: el('bulk', 'div', many) }]);
    expect(r).toMatchObject({ ok: false, why: 'invalid' });
    expect(r.ok === false && r.detail).toMatch(/at most 2,000 elements/);
  });

  it('refuses nesting deeper than the limit', () => {
    let deep = el('leaf', 'span');
    for (let i = 0; i < LIMITS.depth; i++) deep = el(`n${i}`, 'div', [deep]);
    const r = applyOps(baseDesign(), [{ op: 'insert', board: 'b1', at: { parent: 'root' }, element: deep }]);
    expect(r).toMatchObject({ ok: false, why: 'invalid' });
    expect(r.ok === false && r.detail).toMatch(/nest at most 40/);
  });

  it('board order must list every board exactly once', () => {
    expect(applyOps(baseDesign(), [{ op: 'board.order', order: ['b2', 'b1'] }]).ok).toBe(true);
    expect(applyOps(baseDesign(), [{ op: 'board.order', order: ['b1'] }])).toMatchObject({ ok: false, why: 'invalid' });
  });
});

describe('applyOps: names used elsewhere', () => {
  it('refuses to remove a token that is in use, naming where', () => {
    const d = baseDesign();
    const withUse = applyOps(d, [{ op: 'style', board: 'b1', id: 'title', set: { color: 'var(--colour-accent)' } }]);
    expect(withUse.ok).toBe(true);
    if (!withUse.ok) return;
    const r = applyOps(withUse.design, [{ op: 'token.remove', name: 'colour-accent' }]);
    expect(r).toMatchObject({ ok: false, why: 'invalid' });
    expect(r.ok === false && r.detail).toMatch(/board "B1"/);
  });

  it('refuses to remove a state that Play uses', () => {
    const d = { ...baseDesign(), states: { tab: 'prices' } };
    d.boards[0]!.root.children[0] = { ...(d.boards[0]!.root.children[0] as DesignElement), when: { state: 'tab', is: 'prices' } };
    expect(applyOps(d, [{ op: 'state.remove', name: 'tab' }])).toMatchObject({ ok: false, why: 'invalid' });
    expect(usesOf(d, 'state', 'tab')).toEqual(['board "B1"']);
  });

  it('refuses to remove a component an instance still uses', () => {
    const d = baseDesign();
    const comp = { id: 'btn', name: 'Button', root: el('btn-root', 'button', [{ text: 'Go' }]) };
    d.components = [comp];
    d.boards[1]!.root.children.push(el('inst', 'div', [], { component: { id: 'btn' } }));
    expect(applyOps(d, [{ op: 'component.remove', id: 'btn' }])).toMatchObject({ ok: false, why: 'invalid' });
  });
});

describe('touches', () => {
  it('names the element, the parent of a move and the board of a board change', () => {
    expect(touches({ op: 'style', board: 'b1', id: 'title', set: {} })).toEqual(['el:title']);
    expect(touches({ op: 'move', board: 'b1', id: 'a', at: { parent: 'root' } })).toEqual(['el:a', 'kids:root']);
    expect(touches({ op: 'board.set', board: 'b1', set: { x: 1 } })).toEqual(['board:b1']);
    expect(touches({ op: 'title', title: 'x' })).toEqual(['title']);
  });

  it('a change reports what sat under a removed element as well', () => {
    const r = applyOps(baseDesign(), [{ op: 'remove', board: 'b1', id: 'box' }]);
    expect(r.ok && r.touched).toEqual(expect.arrayContaining(['el:box', 'el:a', 'el:b', 'kids:root']));
  });
});

describe('applyOps: undo gives back the exact design', () => {
  const cases: Array<[string, DesignOp[]]> = [
    ['style', [{ op: 'style', board: 'b1', id: 'title', set: { color: 'blue', 'font-size': '20px' } }]],
    ['attrs', [{ op: 'attrs', board: 'b1', id: 'a', set: { title: 'Hi' } }]],
    ['text', [{ op: 'text', board: 'b1', id: 'title', text: '' }]],
    ['props', [{ op: 'props', board: 'b1', id: 'title', set: { name: 'Heading', locked: true } }]],
    ['insert', [{ op: 'insert', board: 'b1', at: { parent: 'box', index: 1 }, element: el('new', 'em', [{ text: 'x' }]) }]],
    ['move', [{ op: 'move', board: 'b1', id: 'a', at: { parent: 'root', index: 0 } }]],
    ['remove', [{ op: 'remove', board: 'b1', id: 'box' }]],
    ['replace', [{ op: 'replace', board: 'b1', id: 'box', element: el('box', 'section', [{ text: 'Only' }]) }]],
    ['board.add', [{ op: 'board.add', board: board('b3', el('r3', 'div')), index: 0 }]],
    ['board.set', [{ op: 'board.set', board: 'b2', set: { name: 'Renamed', w: 640 } }]],
    ['board.set absent keys', [{ op: 'board.set', board: 'b1', set: { locked: true, notes: 'n' } }]],
    ['board.order', [{ op: 'board.order', order: ['b2', 'b1'] }]],
    ['board.remove', [{ op: 'board.remove', board: 'b2' }]],
    ['note.put new', [{ op: 'note.put', note: { id: 'n2', page: 'p1', kind: 'arrow', x: 1, y: 1, w: 10, h: 10, points: [[0, 0], [5, 5]] } }]],
    ['note.put in place', [{ op: 'note.put', note: { id: 'n1', page: 'p1', kind: 'sticky', x: 9, y: 9, w: 10, h: 10, text: 'New' } }]],
    ['note.remove', [{ op: 'note.remove', id: 'n1' }]],
    ['page.put', [{ op: 'page.put', page: { id: 'p2', name: 'Two' } }]],
    ['token.put', [{ op: 'token.put', token: { name: 'space-3', value: '12px', kind: 'space' } }]],
    ['token.remove', [{ op: 'token.remove', name: 'colour-accent' }]],
    ['state.put', [{ op: 'state.put', name: 'tab', value: 'one' }]],
    ['component.put', [{ op: 'component.put', component: { id: 'c1', name: 'Card', root: el('card', 'div', [{ text: 'Card' }]) } }]],
    ['comment.put', [{ op: 'comment.put', comment: { id: 'k1', board: 'b1', at: [0.5, 0.5], text: 'Look', by: 'person', createdAt: 5, replies: [] } }]],
    ['asset.put', [{ op: 'asset.put', id: 'img1', asset: { file: 'img1.png', mime: 'image/png', name: 'Logo' } }]],
    ['title', [{ op: 'title', title: 'Renamed design' }]],
  ];

  it.each(cases)('%s', (_name, ops) => {
    const d = baseDesign();
    // The state before must already hold the thing a few cases remove, so set it up with a first change.
    const setup = applyOps(d, [
      { op: 'state.put', name: 'tab', value: 'x' },
      { op: 'component.put', component: { id: 'c0', name: 'Old', root: el('old-card', 'div') } },
      { op: 'asset.put', id: 'img0', asset: { file: 'img0.png', mime: 'image/png', name: 'Old' } },
    ]);
    expect(setup.ok).toBe(true);
    if (!setup.ok) return;
    const start = setup.design;
    const r = applyOps(start, ops);
    expect(r.ok, r.ok ? '' : r.detail).toBe(true);
    if (!r.ok) return;
    const back = applyOps(r.design, r.undo, { undo: true });
    expect(back.ok, back.ok ? '' : back.detail).toBe(true);
    if (!back.ok) return;
    expect(back.design).toStrictEqual(start);
  });
});

/** A seeded generator, so a failing run can be replayed. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function allElements(d: Design): Array<{ boardId: string; id: string }> {
  const out: Array<{ boardId: string; id: string }> = [];
  const walk = (node: DesignElement, boardId: string) => {
    out.push({ boardId, id: node.id });
    for (const child of node.children) if ('tag' in child) walk(child, boardId);
  };
  for (const b of d.boards) walk(b.root, b.id);
  return out;
}

let serial = 0;
function randomOp(d: Design, r: () => number): DesignOp | null {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const els = allElements(d);
  const target = els.length ? pick(els) : null;
  const kind = Math.floor(r() * 24);
  serial++;
  const fresh = `g${serial}`;
  switch (kind) {
    case 0:
      return target && { op: 'style', board: target.boardId, id: target.id, set: { color: pick(['red', 'blue', '']) } };
    case 1:
      return target && { op: 'text', board: target.boardId, id: target.id, text: pick(['', 'Words', 'More words']) };
    case 2:
      return target && { op: 'attrs', board: target.boardId, id: target.id, set: { title: pick(['T', '']) } };
    case 3:
      return target && { op: 'props', board: target.boardId, id: target.id, set: { locked: r() < 0.5, name: pick(['Name', 'Other']) } };
    case 4:
      return target && { op: 'insert', board: target.boardId, at: { parent: target.id }, element: el(fresh, 'span', [{ text: 'new' }]) };
    case 5: {
      const other = target && pick(els.filter((e) => e.boardId === target.boardId));
      return target && other && { op: 'move', board: target.boardId, id: target.id, at: { parent: other.id } };
    }
    case 6: {
      const nonRoot = els.filter((e) => e.id !== d.boards.find((b) => b.id === e.boardId)?.root.id);
      return nonRoot.length ? { op: 'remove', board: pick(nonRoot).boardId, id: pick(nonRoot).id } : null;
    }
    case 7:
      return target && { op: 'replace', board: target.boardId, id: target.id, element: el(target.id, 'section', [{ text: 'Swapped' }]) };
    case 8:
      return { op: 'board.add', board: board(`bx${serial}`, el(`rx${serial}`, 'div', [el(`cx${serial}`, 'span')])), index: Math.floor(r() * 3) };
    case 9: {
      const b = pick(d.boards);
      return { op: 'board.set', board: b.id, set: pick([{ name: `N${serial}` }, { x: Math.floor(r() * 100) }, { locked: r() < 0.5 }, { notes: 'hi' }]) };
    }
    case 10: {
      const ids = d.boards.map((b) => b.id);
      return { op: 'board.order', order: ids.slice().reverse() };
    }
    case 11:
      return d.boards.length > 1 ? { op: 'board.remove', board: pick(d.boards).id } : null;
    case 12:
      return { op: 'note.put', note: { id: pick(['n1', `nn${serial}`]), page: 'p1', kind: 'sticky', x: 1, y: 2, w: 3, h: 4, text: 'T' } };
    case 13:
      return d.notes.length ? { op: 'note.remove', id: pick(d.notes).id } : null;
    case 14:
      return { op: 'page.put', page: { id: pick(['p1', `pg${serial}`]), name: `Page ${serial}` }, index: Math.floor(r() * 2) };
    case 15:
      return d.pages.length > 1 ? { op: 'page.remove', id: pick(d.pages).id } : null;
    case 16:
      return { op: 'token.put', token: { name: pick(['colour-accent', `tok-${serial}`]), value: pick(['#111', '#222']), kind: 'colour' } };
    case 17:
      return { op: 'token.remove', name: pick(d.tokens.map((t) => t.name).concat(['missing'])) };
    case 18:
      return { op: 'state.put', name: pick(['tab', 'mode']), value: pick(['a', 'b']) };
    case 19:
      return Object.keys(d.states).length ? { op: 'state.remove', name: pick(Object.keys(d.states)) } : null;
    case 20:
      return { op: 'component.put', component: { id: pick(['c1', `c${serial}`]), name: 'C', root: el(`cr${serial}`, 'div', [{ text: 'C' }]) } };
    case 21:
      return d.components.length ? { op: 'component.remove', id: pick(d.components).id } : null;
    case 22:
      return { op: 'comment.put', comment: { id: pick(['k1', `k${serial}`]), board: pick(d.boards).id, at: [0.2, 0.3], text: 'C', by: 'agent', createdAt: serial, replies: [] } };
    default:
      return { op: 'title', title: `Title ${serial}` };
  }
}

describe('applyOps: random change lists', () => {
  it('200 random lists: each applies or changes nothing, and undo gives back the exact design', () => {
    let applied = 0;
    let refused = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed);
      const start = baseDesign();
      const startJson = snapshot(start);
      // Build a list that is valid in turn, then sometimes add one that is not.
      let running = start;
      const list: DesignOp[] = [];
      const length = 1 + Math.floor(r() * 8);
      for (let i = 0; i < length; i++) {
        const op = randomOp(running, r);
        if (!op) continue;
        const step = applyOps(running, [op]);
        if (step.ok) {
          running = step.design;
          list.push(op);
        }
      }
      if (r() < 0.25) list.push({ op: 'style', board: 'b1', id: 'no-such-element', set: { color: 'red' } });
      const outcome = applyOps(start, list);
      expect(snapshot(start)).toBe(startJson);
      if (!outcome.ok) {
        refused++;
        expect(outcome.detail.length).toBeGreaterThan(0);
        continue;
      }
      applied++;
      const back = applyOps(outcome.design, outcome.undo, { undo: true });
      expect(back.ok, `seed ${seed}: ${back.ok ? '' : back.detail}`).toBe(true);
      if (!back.ok) continue;
      expect(back.design, `seed ${seed}`).toStrictEqual(start);
    }
    // Enough lists must succeed for the check to mean something.
    expect(applied).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(10);
  });
});

describe('applyOps: speed', () => {
  it('applies a change of 300 elements in under 20 ms', () => {
    const d = baseDesign();
    const ops: DesignOp[] = Array.from({ length: 300 }, (_, i) => ({
      op: 'insert',
      board: 'b1',
      at: { parent: 'root' },
      element: el(`x${i}`, 'span', [{ text: `Item ${i}` }], { style: { color: 'red', padding: '4px' } }),
    }));
    applyOps(d, ops.slice(0, 20)); // warm up
    // The machine is shared with other builds, so take the best of five runs: the budget is for the work, not for the load.
    const times: number[] = [];
    let last: ReturnType<typeof applyOps> | undefined;
    for (let run = 0; run < 5; run++) {
      const started = performance.now();
      last = applyOps(d, ops);
      times.push(performance.now() - started);
    }
    const took = Math.min(...times);
    expect(last?.ok).toBe(true);
    if (!last?.ok) return;
    expect(last.design.boards[0]!.root.children.length).toBe(302);
    console.info(`applyOps: 300 inserts took ${took.toFixed(2)} ms (best of 5: ${times.map((t) => t.toFixed(1)).join(', ')})`);
    expect(took).toBeLessThan(20);
  });
});
