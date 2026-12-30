import { describe, expect, it } from 'vitest';
import type { Board, ChangeRequest, ChangeResult, Design, DesignElement } from '../../types';
import { createToolPort, type StorePorts } from '../port';

const el = (id: string, tag: DesignElement['tag'], text: string, extra: Partial<DesignElement> = {}): DesignElement => ({
  id, tag, style: {}, children: [{ text }], ...extra,
});

function design(): Design {
  const home: Board = {
    id: 'b1', name: 'Home', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844,
    root: { id: 'b1-root', tag: 'div', style: { background: '#ffffff' }, children: [el('title', 'h1', 'Welcome', { style: { color: '#111111' } }), el('cta', 'button', 'Continue')] },
  };
  return { format: 1, id: 'd1', title: 'Demo', revision: 2, pages: [{ id: 'p1', name: 'Page 1' }], boards: [home], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
}

function store(d: Design, applied: ChangeRequest[] = []): StorePorts {
  return {
    read: () => d,
    apply: (req): ChangeResult => {
      applied.push(req);
      return { ok: true, revision: req.base + 1, applied: req.ops };
    },
  };
}

describe('createToolPort: reading the HTML', () => {
  it('writes a board with an id on every element, so the model can name what to change', () => {
    const port = createToolPort(store(design()));
    const html = port.boardHtml(design(), 'b1');
    expect(html).toContain('data-cid="title"');
    expect(html).toContain('data-cid="cta"');
    expect(html).toContain('Welcome');
  });

  it('writes one element on its own, and says nothing for an id that is not there', () => {
    const port = createToolPort(store(design()));
    expect(port.elementHtml(design(), 'b1', 'title')).toContain('data-cid="title"');
    expect(port.elementHtml(design(), 'b1', 'nope')).toBeUndefined();
  });
});

describe('createToolPort: reading what the model wrote', () => {
  it('reads a board and gives its root', () => {
    const port = createToolPort(store(design()));
    const out = port.parseBoardHtml('<h1>Hello</h1>');
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.root.tag).toBe('h1');
  });

  it('leaves out a script and says what it left out', () => {
    const port = createToolPort(store(design()));
    const out = port.parseBoardHtml('<p>Hi</p><script>alert(1)</script>');
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.dropped?.map((d) => d.what)).toContain('<script>');
  });

  it('refuses an empty board', () => {
    const port = createToolPort(store(design()));
    expect(port.parseBoardHtml('   ').ok).toBe(false);
  });

  it('reads a fragment to insert', () => {
    const port = createToolPort(store(design()));
    const out = port.parseFragment('<p>Note</p>');
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.element.tag).toBe('p');
  });
});

describe('createToolPort: the rest of the port', () => {
  it('passes reads and changes to the store, unchanged', () => {
    const applied: ChangeRequest[] = [];
    const port = createToolPort(store(design(), applied));
    expect(port.read().title).toBe('Demo');
    const res = port.apply({ base: 2, by: 'agent', ops: [{ op: 'title', title: 'New' }], requestId: 'r1' });
    expect(res.ok).toBe(true);
    expect(applied).toHaveLength(1);
  });

  it('has no measured boxes until a preview has drawn the board', () => {
    const port = createToolPort(store(design()));
    expect(port.measure(design(), 'b1')).toBeUndefined();
  });

  it('makes ids that are not used yet', () => {
    const port = createToolPort(store(design()));
    const a = port.newId();
    const b = port.newId();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(4);
  });
});
