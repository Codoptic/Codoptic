import { describe, expect, it } from 'vitest';
import type { Board, BoardBoxes, ChangeRequest, ChangeResult, Design, DesignElement, DesignNode } from '../../types';
import { runTool, type ToolPort } from '../tools';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], extra: Partial<DesignElement> = {}): DesignElement => ({ id, tag, style: {}, children, ...extra });

function design(): Design {
  const home: Board = {
    id: 'b1', name: 'Home', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844,
    root: el('b1-root', 'div', [
      el('title', 'h1', [{ text: 'Welcome' }], { style: { color: '#111111' } }),
      el('cta', 'button', [{ text: 'Continue' }], { style: { background: '#2255cc' } }),
    ]),
  };
  return { format: 1, id: 'd1', title: 'Demo', revision: 4, pages: [{ id: 'p1', name: 'Page 1' }], boards: [home], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
}

/** A port whose HTML is a plain outline, so the tests check the tool glue and not the HTML reader. */
function fakePort(d: Design, apply?: (req: ChangeRequest) => ChangeResult) {
  const requests: ChangeRequest[] = [];
  let n = 0;
  const port: ToolPort = {
    read: () => d,
    apply: (req) => {
      requests.push(req);
      return apply ? apply(req) : { ok: true, revision: req.base + 1, applied: req.ops };
    },
    boardHtml: (_d, boardId) => `<board id="${boardId}"><h1 id="title">Welcome</h1><button id="cta">Continue</button></board>`,
    elementHtml: (_d, _b, id) => (['title', 'cta'].includes(id) ? `<${id === 'title' ? 'h1' : 'button'} id="${id}">…</${id === 'title' ? 'h1' : 'button'}>` : undefined),
    parseBoardHtml: (html) => (html.trim() ? { ok: true, root: el('new-root', 'div', [{ text: html.replace(/<[^>]+>/g, '') }]) } : { ok: false, error: 'the HTML is empty' }),
    parseFragment: (html) => (html.trim() ? { ok: true, element: el('frag', 'p', [{ text: html.replace(/<[^>]+>/g, '') }]) } : { ok: false, error: 'the HTML is empty' }),
    measure: () => undefined as BoardBoxes | undefined,
    newId: () => `id${++n}`,
  };
  return { port, requests };
}

describe('read_outline and read_board', () => {
  it('lists each board with its kind and size, one line each', async () => {
    const { port } = fakePort(design());
    const out = await runTool('read_outline', {}, port);
    expect(out.isError).toBeFalsy();
    expect(out.text).toContain('b1');
    expect(out.text).toContain('Home');
    expect(out.text).toContain('screen 390×844');
    expect(out.text.split('\n').length).toBeLessThanOrEqual(5);
  });

  it('returns the board as compact HTML with ids', async () => {
    const { port } = fakePort(design());
    const out = await runTool('read_board', { board: 'b1' }, port);
    expect(out.text).toContain('id="title"');
    expect(out.text).toContain('id="cta"');
  });

  it('accepts a board name with a leading hash', async () => {
    const { port } = fakePort(design());
    const out = await runTool('read_board', { board: '#b1' }, port);
    expect(out.isError).toBeFalsy();
    expect((await runTool('read_board', { board: `b1 · ${port.read().boards[0]!.name}` }, port)).isError).toBeFalsy();
  });

  it('says plainly when the board is not there', async () => {
    const { port } = fakePort(design());
    const out = await runTool('read_board', { board: 'nope' }, port);
    expect(out.isError).toBe(true);
    expect(out.text).toContain('b1');
  });
});

describe('place_picture', () => {
  it('names the places for a picture when the id is a guess, or says the board has none', async () => {
    const bare = fakePort(design());
    const none = await runTool('place_picture', { board: 'b1', id: 'picture', asset: 'a1' }, bare.port);
    expect(none).toMatchObject({ isError: true, text: expect.stringContaining('It has no place for a picture') });
    const d = design();
    d.boards[0]!.root.children.push(el('hero-img', 'img'));
    const held = await runTool('place_picture', { board: 'b1', id: 'picture', asset: 'a1' }, fakePort(d).port);
    expect(held).toMatchObject({ isError: true, text: expect.stringContaining('Its picture place is hero-img.') });
    expect(bare.requests).toEqual([]);
  });
});

describe('change_elements', () => {
  it('says at once which facts are not in the person\u2019s words, on a board that makes claims', async () => {
    const d = design();
    d.boards[0]!.fill = { layout: 'web-hero', theme: 'cobalt', size: 'desktop', content: {} };
    const { port } = fakePort(d);
    const change = (text: string, given?: string) => runTool('change_elements', { board: 'b1', changes: [{ id: 'title', text }] }, { ...port, given: given === undefined ? undefined : () => given });
    expect((await change('Trusted by 4,500 growers', 'A landing page for growers')).text).toContain('Not in the person\'s words: 4,500');
    expect((await change('Trusted by 4,500 growers', 'We have 4,500 growers')).text).not.toContain('Not in the person');
    expect((await change('Trusted by growers', 'A landing page')).text).not.toContain('Not in the person');
    expect((await change('Trusted by 4,500 growers')).text).not.toContain('Not in the person');
    d.boards[0]!.fill.layout = 'dashboard-overview';
    expect((await change('4,500 orders', 'A dashboard')).text).not.toContain('Not in the person');
  });

  it('turns each change into operations and applies them as one request', async () => {
    const { port, requests } = fakePort(design());
    const out = await runTool('change_elements', {
      board: 'b1',
      changes: [
        { id: 'title', text: 'Good evening' },
        { id: 'cta', style: { background: 'var(--colour-accent)' } },
      ],
    }, port);
    expect(out.isError).toBeFalsy();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.base).toBe(4);
    expect(requests[0]?.by).toBe('agent');
    expect(requests[0]?.ops).toEqual([
      { op: 'text', board: 'b1', id: 'title', text: 'Good evening' },
      { op: 'style', board: 'b1', id: 'cta', set: { background: 'var(--colour-accent)' } },
    ]);
  });

  it('puts an inserted element before the named sibling', async () => {
    const { port, requests } = fakePort(design());
    await runTool('change_elements', { board: 'b1', changes: [{ id: 'cta', insert: { into: 'b1-root', before: 'cta', html: '<p>Note</p>' } }] }, port);
    const op = requests[0]?.ops[0];
    expect(op).toMatchObject({ op: 'insert', board: 'b1', at: { parent: 'b1-root', index: 1 } });
  });

  it('counts the index without the moved element when moving inside its own parent', async () => {
    const { port, requests } = fakePort(design());
    await runTool('change_elements', { board: 'b1', changes: [{ id: 'title', move: { into: 'b1-root', before: 'cta' } }, { id: 'cta', remove: true }] }, port);
    expect(requests[0]?.ops).toEqual([
      { op: 'move', board: 'b1', id: 'title', at: { parent: 'b1-root', index: 0 } },
      { op: 'remove', board: 'b1', id: 'cta' },
    ]);
  });

  it('answers a change with no change named, without touching the design', async () => {
    const { port, requests } = fakePort(design());
    const out = await runTool('change_elements', { board: 'b1', changes: [{ id: 'title' }] }, port);
    expect(out.isError).toBe(true);
    expect(out.text).toContain('title');
    expect(requests).toHaveLength(0);
  });

  it('gives back the present state of an element that is not there, with one sentence on what to do', async () => {
    const { port, requests } = fakePort(design());
    const out = await runTool('change_elements', { board: 'b1', changes: [{ id: '#missing', text: 'Hi' }] }, port);
    expect(out.isError).toBe(true);
    expect(out.text).toContain('missing');
    expect(out.text.split('\n').length).toBeLessThanOrEqual(3);
    expect(requests).toHaveLength(0);
  });

  it('when a person changed the board since it was read, gives back the present state of what it touched', async () => {
    const { port } = fakePort(design(), () => ({ ok: false, why: 'stale', revision: 6, touched: ['title'], design: design() }));
    const out = await runTool('change_elements', { board: 'b1', changes: [{ id: 'title', text: 'Hi' }] }, port);
    expect(out.isError).toBe(true);
    expect(out.text).toContain('<h1 id="title">');
    expect(out.text).toMatch(/read the board again/i);
  });

  it('forgives a leading hash in the id, and a text key written as words', async () => {
    const { port, requests } = fakePort(design());
    await runTool('change_elements', { board: 'b1', changes: [{ id: '#title', words: 'Hello' }] }, port);
    expect(requests[0]?.ops[0]).toEqual({ op: 'text', board: 'b1', id: 'title', text: 'Hello' });
  });
});

describe('change_elements forgives style names that are close, and drops the rest', () => {
  it('writes a camel-case style as its CSS name, and applies it', async () => {
    const { port, requests } = fakePort(design());
    const out = await runTool('change_elements', { board: 'b1', changes: [{ id: 'title', style: { fontSize: '40px', color: '#222222' } }] }, port);
    expect(out.isError).toBeFalsy();
    expect(requests[0]?.ops).toEqual([{ op: 'style', board: 'b1', id: 'title', set: { 'font-size': '40px', color: '#222222' } }]);
    expect(out.text).toMatch(/fontSize is written as font-size/);
  });

  it('drops a style that is not allowed with a note, and makes the rest of the change', async () => {
    const { port, requests } = fakePort(design());
    const out = await runTool('change_elements', {
      board: 'b1',
      changes: [
        { id: 'title', style: { background: 'url(https://example.com/x.png)', color: '#222222' } },
        { id: 'cta', text: 'Go' },
      ],
    }, port);
    expect(out.isError).toBeFalsy();
    expect(requests[0]?.ops).toEqual([
      { op: 'style', board: 'b1', id: 'title', set: { color: '#222222' } },
      { op: 'text', board: 'b1', id: 'cta', text: 'Go' },
    ]);
    expect(out.text).toMatch(/The style "background" is left out/);
  });

  it('refuses the change only when no style is left and nothing else changes', async () => {
    const { port, requests } = fakePort(design());
    const out = await runTool('change_elements', { board: 'b1', changes: [{ id: 'title', style: { background: 'url(https://example.com/x.png)' } }] }, port);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/background/);
    expect(requests).toHaveLength(0);
  });
});

describe('write_board', () => {
  it('adds a board to the right of the others and names it', async () => {
    const { port, requests } = fakePort(design());
    const out = await runTool('write_board', { name: 'Settings', kind: 'screen', width: 390, height: 844, html: '<h1>Settings</h1>' }, port);
    expect(out.isError).toBeFalsy();
    const op = requests[0]?.ops[0];
    expect(op).toMatchObject({ op: 'board.add' });
    if (op?.op !== 'board.add') throw new Error('not a board.add');
    expect(op.board.name).toBe('Settings');
    expect(op.board.x).toBeGreaterThan(390);
    expect(out.text).toContain('Settings');
  });

  it('refuses an empty board and writes nothing', async () => {
    const { port, requests } = fakePort(design());
    const out = await runTool('write_board', { name: 'Empty', kind: 'screen', width: 390, height: 844, html: '  ' }, port);
    expect(out.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it('refuses a kind it does not know', async () => {
    const { port } = fakePort(design());
    const out = await runTool('write_board', { name: 'X', kind: 'hologram', width: 10, height: 10, html: '<p>x</p>' }, port);
    expect(out.isError).toBe(true);
  });
});

describe('set_tokens', () => {
  it('writes tokens, accepting the name with or without the leading dashes, and infers the kind', async () => {
    const { port, requests } = fakePort(design());
    await runTool('set_tokens', { tokens: { '--colour-accent': '#2255cc', 'space-3': '12px' } }, port);
    expect(requests[0]?.ops).toEqual([
      { op: 'token.put', token: { name: 'colour-accent', value: '#2255cc', kind: 'colour' } },
      { op: 'token.put', token: { name: 'space-3', value: '12px', kind: 'space' } },
    ]);
  });
});

describe('check_board', () => {
  it('says it passes when there is nothing to report', async () => {
    const { port } = fakePort(design());
    const out = await runTool('check_board', { board: 'b1' }, port);
    expect(out.isError).toBeFalsy();
    expect(out.text).toMatch(/no faults/i);
  });

  it('lists faults first, each with its element id', async () => {
    const d = design();
    const { port } = fakePort(d);
    port.measure = () => ({ board: 'b1', revision: 4, boxes: { 'b1-root': { x: 0, y: 0, w: 390, h: 844, scrollW: 390, scrollH: 844 }, title: { x: 20, y: 20, w: 100, h: 30, scrollW: 260, scrollH: 30, size: 28, colour: 'rgb(17,17,17)', font: 'Inter' } } });
    const out = await runTool('check_board', { board: 'b1' }, port);
    expect(out.text.split('\n')[0]).toMatch(/^fault/);
    expect(out.text).toContain('title');
  });
});
