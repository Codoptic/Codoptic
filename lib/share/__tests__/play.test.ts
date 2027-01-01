import { describe, expect, it } from 'vitest';
import type { Design, DesignElement } from '@/lib/codesign/types';
import { buildSnapshot } from '../snapshot';
import { frameCsp, FORWARD_SOURCE, playerSource } from '../player';
import { PAGE_SCRIPT } from '../page';
import { BRIDGE_SOURCE } from '@/lib/codesign/bridge';

const el = (id: string, over: Partial<DesignElement> = {}): DesignElement => ({ id, tag: 'button', style: {}, children: [{ text: `Press ${id}` }], ...over });

function design(): Design {
  const home = el('home', {
    children: [
      el('tab', { interactions: [{ on: 'press', do: 'set', state: 'tab', value: 'prices' }] }),
      el('next', { interactions: [{ on: 'press', do: 'go', board: 'bOther' }, { on: 'press', do: 'go', board: 'bUnchosen' }] }),
      el('open', { interactions: [{ on: 'press', do: 'open', href: 'https://example.invalid/PLANTED-OUT' }] }),
      el('show', { interactions: [{ on: 'press', do: 'show', element: 'panel' }, { on: 'press', do: 'show', element: 'otherPanel' }] }),
      el('panel', { when: { state: 'tab', is: 'prices' }, children: [{ text: 'Prices' }] }),
      el('hiddenTarget', { hidden: true }),
      el('mute', { style: { display: 'none' }, children: [{ text: 'PLANTED-HIDDEN' }] }),
    ],
  });
  const other = el('otherPanel', { tag: 'div', children: [{ text: 'Other' }] });
  return {
    format: 1, id: 'f'.repeat(16), title: 'Plan', revision: 3, createdAt: 1, updatedAt: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [],
    states: { tab: 'home', unusedSecret: 'PLANTED-STATE' },
    boards: [
      { id: 'bHome', name: 'Home', page: 'p', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root: { ...home, children: [...home.children, el('back', { interactions: [{ on: 'press', do: 'back' }] }), el('go2', { interactions: [{ on: 'press', do: 'go', board: 'bOther' }] })] } as DesignElement },
      { id: 'bOther', name: 'Other', page: 'p', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root: { ...other, children: [{ text: 'Other' }] } as DesignElement },
      { id: 'bUnchosen', name: 'Unchosen', page: 'p', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root: el('u', { children: [{ text: 'U' }] }) },
    ],
    assets: {},
  } as unknown as Design;
}

describe('play rules carried into the copy', () => {
  const snap = buildSnapshot(design(), ['bHome', 'bOther'], () => null);
  const home = snap.boards.find((b) => b.name === 'Home')!;
  const text = JSON.stringify(snap);

  it('keeps set, go between chosen boards, back and show of a same-board element, renumbered', () => {
    const all = Object.values(home.play);
    const actions = all.flatMap((p) => p.interactions ?? []);
    expect(actions).toContainEqual({ on: 'press', do: 'set', state: 's1', value: 'prices' });
    expect(actions).toContainEqual({ on: 'press', do: 'go', board: 'b2' });
    expect(actions).toContainEqual({ on: 'press', do: 'back' });
    const shows = actions.filter((a) => a.do === 'show');
    expect(shows).toHaveLength(1);
    expect(snap.states).toEqual([{ id: 's1', start: 'home' }]);
  });

  it('drops a press to a board that was not chosen, and a show of an element on another board', () => {
    const actions = Object.values(home.play).flatMap((p) => p.interactions ?? []);
    expect(actions.filter((a) => a.do === 'go').every((a) => a.do === 'go' && ['b2', 'b1'].includes(a.board))).toBe(true);
    expect(JSON.stringify(snap)).not.toContain('bUnchosen');
    expect(JSON.stringify(snap)).not.toContain('otherPanel');
  });

  it('never carries an external open, a hidden word, an unused state, or a design id', () => {
    expect(text).not.toContain('PLANTED-OUT');
    expect(text).not.toContain('example.invalid');
    expect(text).not.toContain('PLANTED-HIDDEN');
    expect(text).not.toContain('PLANTED-STATE');
    expect(text).not.toContain('unusedSecret');
    expect(text).not.toContain('bHome');
  });

  it('a when rule keeps its renumbered state and its value', () => {
    const panel = Object.values(home.play).find((p) => p.when);
    expect(panel?.when).toEqual({ state: 's1', is: 'prices' });
  });
});

describe('the player', () => {
  const snap = buildSnapshot(design(), ['bHome', 'bOther'], () => null);
  const scripts = [BRIDGE_SOURCE, FORWARD_SOURCE];
  const load = () => new Function(`${playerSource(frameCsp(scripts.map((s) => `sha256-${s.length}`)))}\nreturn cdxBoardDocument;`)() as (board: unknown, states: unknown, css: string) => string;

  it('builds a frame from a board with the same bridge as Play, and its own policy', () => {
    const doc = load()(snap.boards[0], snap.states, snap.css);
    expect(doc).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(doc).toContain(BRIDGE_SOURCE);
    expect(doc).toContain(FORWARD_SOURCE);
    expect(doc).toContain('id="cdx-play"');
    // The play data is JSON inside a script: no script can close early.
    const json = /<script type="application\/json" id="cdx-play">([\s\S]*?)<\/script>/.exec(doc)![1]!;
    expect(JSON.parse(json).states).toEqual({ s1: 'home' });
  });

  it('the bridge and the forwarder never close their script early', () => {
    expect(BRIDGE_SOURCE.toLowerCase()).not.toContain('</script');
    expect(FORWARD_SOURCE.toLowerCase()).not.toContain('</script');
  });

  it('the visitor page holds the player text and has a syntax-valid script', () => {
    expect(PAGE_SCRIPT).toContain('cdxBoardDocument');
    // A closing script tag inside the page script would end it early in the browser (the hash would then match nothing).
    expect(PAGE_SCRIPT.toLowerCase()).not.toContain('</script');
    expect(() => new Function(PAGE_SCRIPT)).not.toThrow();
  });
});

describe('components, charts and empty places', () => {
  it('a component copy keeps its rendered words and drops the component marker; an empty picture place stays', () => {
    const d = design();
    const home = d.boards[0]!.root;
    d.boards[0]!.root = { ...home, children: [...home.children, el('comp', { component: { id: 'c1', overrides: { x: { text: 'Shown' } } }, children: [{ text: 'Shown' }] }), el('pic', { tag: 'img', attrs: { alt: 'Picture' }, children: [] }), el('bars', { tag: 'div', children: [el('bar1', { tag: 'div', style: { height: '40px', width: '10px' }, children: [] })] })] } as DesignElement;
    const snap = buildSnapshot(d, ['bHome'], () => null);
    const html = snap.boards[0]!.html;
    expect(html).toContain('Shown');
    expect(html).not.toContain('component');
    expect(html).toContain('<img');
    expect(html).toContain('height:40px');
  });
});
