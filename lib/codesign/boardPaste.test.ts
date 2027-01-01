import { describe, expect, it } from 'vitest';
import { blankBoard } from './template';
import { planPaste, picturesUsedBy } from './boardPaste';
import type { Clip } from './boardClip';
import type { Board, Design, DesignElement } from './types';

/** The element children of a node (text is left out). */
const kids = (e: DesignElement): DesignElement[] => e.children.filter((c): c is DesignElement => 'tag' in c);

const el = (id: string, tag: DesignElement['tag'], extra: Partial<DesignElement> = {}, children: DesignElement['children'] = []): DesignElement => ({ id, tag, style: {}, children, ...extra });

function design(id: string, boards: Array<{ id: string; root: string }>): Design {
  const made = boards.map((b) => ({ ...blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1'), id: b.id, root: { ...blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1').root, id: b.root } }));
  return { id, title: 't', revision: 0, pages: [{ id: 'page-1', name: 'Page 1' }], boards: made, tokens: [], notes: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 1, updatedAt: 1 } as unknown as Design;
}

function counter() {
  let n = 0;
  return () => `n${++n}`;
}

const menu = el('menu', 'div', { name: 'Menu' });
const source = (): Clip => {
  const home = blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1');
  home.id = 'home';
  home.root = { ...home.root, id: 'home-root', children: [
    el('to-prices', 'button', { interactions: [{ on: 'press', do: 'go', board: 'prices' }] }, [{ text: 'Prices' }]),
    el('to-menu', 'button', { interactions: [{ on: 'press', do: 'toggle', element: 'menu-box' }] }, [{ text: 'Menu' }]),
    el('link', 'a', { attrs: { href: '#prices-root' } }, [{ text: 'See prices' }]),
    el('gone', 'a', { attrs: { href: '#nowhere' } }, [{ text: 'Nowhere' }]),
    el('menu-box', 'div', { name: 'Menu box', hidden: true }),
  ] };
  const prices = blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1');
  prices.id = 'prices';
  prices.name = 'Prices';
  prices.root = { ...prices.root, id: 'prices-root', children: [el('back', 'a', { attrs: { href: '#home-root' } }, [{ text: 'Back' }])] };
  return { fromDesign: 'd-a', fromBoard: 'home', boards: [home, prices], elements: [], assets: {} };
};

describe('planPaste for boards', () => {
  it('in the same design, a link to a copied board goes to its copy, and a link to a board still there is kept', () => {
    const clip = source();
    const target = design('d-a', [{ id: 'home', root: 'home-root' }, { id: 'prices', root: 'prices-root' }, { id: 'other', root: 'other-root' }]);
    const out = planPaste({ target, clip, nextId: counter(), offset: { dx: 40, dy: 40 }, pictures: {} });
    const [home, prices] = out.ops.map((o) => (o as { board: Board }).board);
    const link = kids(home!.root).find((c) => c.id !== undefined && c.tag === 'a' && c.children.some((x) => 'text' in x && x.text === 'See prices'))!;
    expect(link.attrs?.href).toBe(`#${prices!.root.id}`);
    expect(kids(home!.root).find((c) => c.tag === 'button' && c.children.some((x) => 'text' in x && x.text === 'Prices'))!.interactions).toEqual([{ on: 'press', do: 'go', board: prices!.id }]);
    expect(out.removedLinks).toBe(1);
  });

  it('in another design, a link to a board that was not copied is removed (the words stay) and counted', () => {
    const clip = source();
    const target = design('d-b', [{ id: 'board-1', root: 'root' }]);
    const out = planPaste({ target, clip, nextId: counter(), offset: { dx: 0, dy: 0 }, pictures: {} });
    const home = (out.ops[0] as { board: { root: DesignElement } }).board.root;
    const gone = kids(home).find((c) => c.children.some((x) => 'text' in x && x.text === 'Nowhere'))!;
    expect(gone.tag).toBe('span');
    expect(gone.attrs?.href).toBeUndefined();
    // The press to the board that was copied too still works; the press to a board neither copied nor in the design is removed.
    const menuPress = kids(home).find((c) => c.children.some((x) => 'text' in x && x.text === 'Prices'))!;
    expect(menuPress.interactions).toEqual([{ on: 'press', do: 'go', board: out.boardIds[1]! }]);
    expect(out.removedLinks).toBeGreaterThanOrEqual(1);
  });

  it('keeps a press to a board of the same design that was not copied', () => {
    const clip = source();
    clip.boards = [clip.boards[0]!];
    const target = design('d-a', [{ id: 'home', root: 'home-root' }, { id: 'prices', root: 'prices-root' }]);
    const out = planPaste({ target, clip, nextId: counter(), offset: { dx: 0, dy: 0 }, pictures: {} });
    const home = (out.ops[0] as { board: { root: DesignElement } }).board.root;
    expect(kids(home).find((c) => c.children.some((x) => 'text' in x && x.text === 'Prices'))!.interactions).toEqual([{ on: 'press', do: 'go', board: 'prices' }]);
  });
});

describe('planPaste for pictures', () => {
  it('names a picture it could not bring and leaves its place out', () => {
    const clip = source();
    clip.boards[0]!.root.children.push(el('photo', 'img', { attrs: { src: 'asset:abc123def456' } }));
    clip.assets = { abc123def456: { name: 'harbour.jpg', mime: 'image/jpeg' } };
    expect(picturesUsedBy(clip)).toEqual(['abc123def456']);
    const target = design('d-b', [{ id: 'board-1', root: 'root' }]);
    const out = planPaste({ target, clip, nextId: counter(), offset: { dx: 0, dy: 0 }, pictures: {} });
    expect(out.missingPictures).toEqual(['harbour.jpg']);
    const home = (out.ops[0] as { board: { root: DesignElement } }).board.root;
    expect(kids(home).some((c) => c.tag === 'img')).toBe(false);
  });

  it('uses the picture copied into the design', () => {
    const clip = source();
    clip.boards[0]!.root.children.push(el('photo', 'img', { attrs: { src: 'asset:abc123def456' } }));
    clip.assets = { abc123def456: { name: 'harbour.jpg', mime: 'image/jpeg' } };
    const target = design('d-b', [{ id: 'board-1', root: 'root' }]);
    const out = planPaste({ target, clip, nextId: counter(), offset: { dx: 0, dy: 0 }, pictures: { abc123def456: 'fff000fff000' } });
    const home = (out.ops[0] as { board: { root: DesignElement } }).board.root;
    expect(kids(home).find((c) => c.tag === 'img')!.attrs?.src).toBe('asset:fff000fff000');
    expect(out.missingPictures).toEqual([]);
  });
});

describe('planPaste for elements', () => {
  it('puts copied elements into the chosen parent with new ids', () => {
    const clip: Clip = { fromDesign: 'd-a', fromBoard: 'home', boards: [], elements: [menu], assets: {} };
    const target = design('d-a', [{ id: 'home', root: 'home-root' }]);
    const out = planPaste({ target, clip, nextId: counter(), offset: { dx: 0, dy: 0 }, into: { board: 'home', parent: 'home-root' }, pictures: {} });
    expect(out.ops).toEqual([{ op: 'insert', board: 'home', at: { parent: 'home-root' }, element: { ...menu, id: 'n1', style: {}, children: [] } }]);
    expect(out.elementIds).toEqual(['n1']);
  });

  it('keeps an action and a link to an element that is still on the board it is pasted into (same design)', () => {
    const board = blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1');
    board.id = 'home';
    board.root = { ...board.root, id: 'home-root', children: [el('menu-box', 'div', { name: 'Menu box' })] };
    const target = design('d-a', [{ id: 'home', root: 'home-root' }]);
    target.boards = [board];
    const copied = el('open', 'button', { interactions: [{ on: 'press', do: 'toggle', element: 'menu-box' }] }, [{ text: 'Menu' }]);
    const link = el('to-menu', 'a', { attrs: { href: '#menu-box' } }, [{ text: 'Menu link' }]);
    const clip: Clip = { fromDesign: 'd-a', fromBoard: 'home', boards: [], elements: [copied, link], assets: {} };
    const out = planPaste({ target, clip, nextId: counter(), offset: { dx: 0, dy: 0 }, into: { board: 'home', parent: 'home-root' }, pictures: {} });
    const [button, anchor] = out.ops.map((o) => (o as { element: DesignElement }).element);
    expect(button!.interactions).toEqual([{ on: 'press', do: 'toggle', element: 'menu-box' }]);
    expect(anchor!.attrs?.href).toBe('#menu-box');
    expect(out.removedLinks).toBe(0);
  });
});
