import { describe, expect, it } from 'vitest';
import type { Board, BoardBoxes, DesignElement, DesignNode, Design, Finding } from '../../types';
import { checkDesign } from '../index';

type Boxes = BoardBoxes['boxes'];

function el(id: string, tag: DesignElement['tag'], children: DesignNode[] = [], extra: Partial<DesignElement> = {}): DesignElement {
  return { id, tag, style: {}, children, ...extra };
}
const txt = (text: string): DesignNode => ({ text });

function board(id: string, kind: Board['kind'], w: number, h: number, children: DesignNode[], rootStyle: Record<string, string> = { background: '#ffffff' }): Board {
  return { id, name: `Board ${id}`, page: 'p1', kind, x: 0, y: 0, w, h, root: el(`${id}-root`, 'div', children, { style: rootStyle }) };
}

function design(boards: Board[], extra: Partial<Design> = {}): Design {
  return {
    format: 1, id: 'd1', title: 'Test', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards, notes: [], tokens: [], tweaks: [],
    states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0, ...extra,
  };
}

const box = (x: number, y: number, w: number, h: number, extra: Partial<Boxes[string]> = {}): Boxes[string] => ({ x, y, w, h, scrollW: w, scrollH: h, ...extra });

function measure(boardId: string, boxes: Boxes) {
  return { board: boardId, revision: 1, boxes };
}

/** The first board of a design: the tests build one screen at a time. */
function firstBoard(d: Design): Board {
  const b = d.boards[0];
  if (!b) throw new Error('no board');
  return b;
}

/** The boxes of the first measured board: the tests build one board at a time. */
function boxes0(ms: BoardBoxes[]): Boxes {
  const first = ms[0];
  if (!first) throw new Error('no measured board');
  return first.boxes;
}

function faultsOf(findings: Finding[]) {
  return findings.filter((f) => f.level === 'fault');
}

/** A phone screen that follows every rule: real words, large enough type, contrast, targets, tokens. */
function goodScreen() {
  const b = board('s1', 'screen', 390, 844, [
    el('title', 'h1', [txt('Welcome back')], { style: { color: '#111111', 'font-size': '28px', 'font-family': 'Inter' } }),
    el('body', 'p', [txt('Pick up where you left off.')], { style: { color: '#333333', 'font-size': '16px', 'font-family': 'Inter' } }),
    el('cta', 'button', [txt('Continue')], { style: { background: '#2255cc', color: '#ffffff', 'font-size': '16px' }, interactions: [{ on: 'press', do: 'go', board: 's2' }] }),
  ]);
  const measured = measure('s1', {
    's1-root': box(0, 0, 390, 844),
    title: box(24, 80, 300, 40, { size: 28, colour: 'rgb(17, 17, 17)', font: 'Inter, sans-serif', lines: 1 }),
    body: box(24, 130, 300, 24, { size: 16, colour: 'rgb(51, 51, 51)', font: 'Inter, sans-serif', lines: 1 }),
    // In the thumb's reach, so no half of the screen is empty.
    cta: box(24, 440, 200, 48, { size: 16, colour: 'rgb(255, 255, 255)', font: 'Inter, sans-serif', lines: 1 }),
  });
  const b2 = board('s2', 'screen', 390, 844, [txt('Next')]);
  return { design: design([b, b2]), measured: [measured, measure('s2', { 's2-root': box(0, 0, 390, 844) })] };
}

describe('checkDesign on a good board', () => {
  it('reports no faults for a screen that follows every rule', () => {
    const { design: d, measured } = goodScreen();
    expect(faultsOf(checkDesign({ design: d, measured }))).toEqual([]);
  });
});

describe('overflow', () => {
  it('flags a heading whose words need more width than its box', () => {
    const { design: d, measured } = goodScreen();
    boxes0(measured).title = box(24, 80, 300, 40, { size: 28, scrollW: 420, colour: 'rgb(17, 17, 17)', font: 'Inter', lines: 1 });
    const hit = checkDesign({ design: d, measured }).find((f) => f.rule === 'overflow');
    expect(hit?.level).toBe('fault');
    expect(hit?.text).toContain('420');
    expect(hit?.element).toBe('title');
  });

  it('does not flag a fluid board that grows in height', () => {
    const b = board('f1', 'document', 794, 1123, [el('p1', 'p', [txt('Long text')], { style: { color: '#111111' } })]);
    b.fluid = true;
    const m = measure('f1', { 'f1-root': box(0, 0, 794, 1123), p1: box(0, 0, 794, 200, { scrollH: 1800, size: 12, colour: 'rgb(17,17,17)', font: 'Arial' }) });
    expect(faultsOf(checkDesign({ design: design([b]), measured: [m] })).filter((f) => f.rule === 'overflow')).toEqual([]);
  });
});

describe('outside', () => {
  it('flags an element whose right edge passes the board frame', () => {
    const { design: d, measured } = goodScreen();
    boxes0(measured).cta = box(200, 180, 240, 48, { size: 16, colour: 'rgb(255, 255, 255)', font: 'Inter', lines: 1 });
    const hit = checkDesign({ design: d, measured }).find((f) => f.rule === 'outside');
    expect(hit?.level).toBe('fault');
    expect(hit?.text).toContain('440');
  });
});

describe('overlap', () => {
  it('flags two text boxes that cover much of each other', () => {
    const { design: d, measured } = goodScreen();
    boxes0(measured).body = box(24, 90, 300, 24, { size: 16, colour: 'rgb(51, 51, 51)', font: 'Inter', lines: 1 });
    expect(checkDesign({ design: d, measured }).some((f) => f.rule === 'overlap' && f.level === 'fault')).toBe(true);
  });

  it('does not flag boxes that only touch at an edge', () => {
    const { design: d, measured } = goodScreen();
    boxes0(measured).body = box(24, 120, 300, 24, { size: 16, colour: 'rgb(51, 51, 51)', font: 'Inter', lines: 1 });
    boxes0(measured).title = box(24, 80, 300, 40, { size: 28, colour: 'rgb(17, 17, 17)', font: 'Inter', lines: 1 });
    expect(checkDesign({ design: d, measured }).filter((f) => f.rule === 'overlap')).toEqual([]);
  });

  it('does not flag a text box laid on a picture when it is declared as behind it', () => {
    const b = board('h1', 'social', 1080, 1080, [
      el('hero', 'img', [], { attrs: { src: 'asset:a1', alt: 'Hero' } }),
      el('cap', 'p', [txt('Summer sale')], { style: { color: '#ffffff' }, }),
    ]);
    const d = design([b], { assets: { a1: { file: 'a1.png', mime: 'image/png', name: 'hero' } } });
    const m = measure('h1', { 'h1-root': box(0, 0, 1080, 1080), hero: box(0, 0, 1080, 1080), cap: box(80, 80, 500, 60, { size: 40, colour: 'rgb(255,255,255)', font: 'Inter', behind: 'hero', lines: 1 }) });
    expect(checkDesign({ design: d, measured: [m] }).filter((f) => f.rule === 'overlap')).toEqual([]);
  });

  it('does not flag a child inside its own parent', () => {
    const b = board('c1', 'screen', 390, 844, [el('card', 'div', [el('inner', 'p', [txt('Hello')], { style: { color: '#111111' } })])]);
    const m = measure('c1', { 'c1-root': box(0, 0, 390, 844), card: box(16, 16, 358, 120), inner: box(24, 24, 200, 24, { size: 16, colour: 'rgb(17,17,17)', font: 'Inter', lines: 1 }) });
    expect(checkDesign({ design: design([b]), measured: [m] }).filter((f) => f.rule === 'overlap')).toEqual([]);
  });
});

describe('contrast', () => {
  it('flags grey text that falls just under 4.5 to 1 on white', () => {
    const { design: d, measured } = goodScreen();
    boxes0(measured).body = box(24, 130, 300, 24, { size: 16, colour: 'rgb(119, 119, 119)', font: 'Inter', lines: 1 });
    const hit = checkDesign({ design: d, measured }).find((f) => f.rule === 'contrast');
    expect(hit?.level).toBe('fault');
    expect(hit?.text).toContain('4.48');
  });

  it('accepts 3 to 1 for large text', () => {
    const { design: d, measured } = goodScreen();
    boxes0(measured).title = box(24, 80, 300, 40, { size: 24, colour: 'rgb(136, 136, 136)', font: 'Inter', lines: 1 });
    expect(checkDesign({ design: d, measured }).filter((f) => f.rule === 'contrast')).toEqual([]);
  });

  it('skips text whose background cannot be read, rather than guessing', () => {
    const { design: d, measured } = goodScreen();
    firstBoard(d).root.style = { background: 'linear-gradient(#fff, #000)' };
    firstBoard(d).root.children = firstBoard(d).root.children.map((c) => ('tag' in c && c.id === 'body' ? { ...c, style: { ...c.style, background: 'url(x.png)' } } : c));
    boxes0(measured).body = box(24, 130, 300, 24, { size: 16, colour: 'rgb(119, 119, 119)', font: 'Inter', lines: 1 });
    expect(checkDesign({ design: d, measured }).filter((f) => f.rule === 'contrast')).toEqual([]);
  });
});

describe('small-text', () => {
  it('holds a document to 12 px, the smallest print type that is fair', () => {
    const b = board('dd', 'document', 794, 1123, [el('p', 'p', [txt('Body words')], { style: { color: '#111111' } })]);
    const m = measure('dd', { 'dd-root': box(0, 0, 794, 1123), p: box(0, 0, 300, 20, { size: 11, colour: 'rgb(17,17,17)', font: 'Arial', lines: 1 }) });
    expect(checkDesign({ design: design([b]), measured: [m] }).some((f) => f.rule === 'small-text' && f.level === 'fault')).toBe(true);
  });

  it('flags type under 12 px on a phone screen', () => {
    const { design: d, measured } = goodScreen();
    boxes0(measured).body = box(24, 130, 300, 24, { size: 10, colour: 'rgb(51, 51, 51)', font: 'Inter', lines: 1 });
    const hit = checkDesign({ design: d, measured }).find((f) => f.rule === 'small-text');
    expect(hit?.level).toBe('fault');
    expect(hit?.text).toContain('10');
  });

  it('scales the minimum with the width of a slide', () => {
    const s = board('sl1', 'slide', 1920, 1080, [el('t', 'p', [txt('Revenue')], { style: { color: '#111111' } })]);
    const m = measure('sl1', { 'sl1-root': box(0, 0, 1920, 1080), t: box(100, 100, 600, 40, { size: 20, colour: 'rgb(17,17,17)', font: 'Inter', lines: 1 }) });
    expect(checkDesign({ design: design([s]), measured: [m] }).some((f) => f.rule === 'small-text' && f.level === 'fault')).toBe(true);
  });
});

describe('small-target', () => {
  it('flags a 36 px button on a screen', () => {
    const { design: d, measured } = goodScreen();
    boxes0(measured).cta = box(24, 180, 200, 36, { size: 16, colour: 'rgb(255,255,255)', font: 'Inter', lines: 1 });
    expect(checkDesign({ design: d, measured }).some((f) => f.rule === 'small-target' && f.level === 'fault')).toBe(true);
  });

  it('leaves a link inside a sentence alone', () => {
    const b = board('t2', 'screen', 390, 844, [el('p', 'p', [txt('Read the '), el('lnk', 'a', [txt('terms')], { attrs: { href: 'https://example.com/terms' } }), txt('.')], { style: { color: '#111111' } })]);
    const m = measure('t2', { 't2-root': box(0, 0, 390, 844), p: box(24, 24, 300, 24, { size: 16, colour: 'rgb(17,17,17)', font: 'Inter', lines: 1 }), lnk: box(100, 26, 40, 18, { size: 16, colour: 'rgb(17,17,17)', font: 'Inter', lines: 1 }) });
    expect(checkDesign({ design: design([b]), measured: [m] }).filter((f) => f.rule === 'small-target')).toEqual([]);
  });
});

describe('placeholder', () => {
  it('flags lorem ipsum as a fault', () => {
    const b = board('p1', 'document', 794, 1123, [el('p', 'p', [txt('Lorem ipsum dolor sit amet')], { style: { color: '#111111' } })]);
    const m = measure('p1', { 'p1-root': box(0, 0, 794, 1123), p: box(0, 0, 400, 20, { size: 12, colour: 'rgb(17,17,17)', font: 'Arial', lines: 1 }) });
    expect(checkDesign({ design: design([b]), measured: [m] }).some((f) => f.rule === 'placeholder' && f.level === 'fault')).toBe(true);
  });

  it('treats a [PLACEHOLDER] for a fact the brief lacks as a fault: markers never reach a board', () => {
    const b = board('p2', 'document', 794, 1123, [el('p', 'p', [txt('Price: [PLACEHOLDER: monthly price]')], { style: { color: '#111111' } })]);
    const m = measure('p2', { 'p2-root': box(0, 0, 794, 1123), p: box(0, 0, 400, 20, { size: 12, colour: 'rgb(17,17,17)', font: 'Arial', lines: 1 }) });
    const hits = checkDesign({ design: design([b]), measured: [m] }).filter((f) => f.rule === 'placeholder');
    expect(hits.length).toBe(1);
    expect(hits.map((f) => f.level)).toEqual(['fault']);
  });
});

describe('stray-value', () => {
  it('advises when a colour is typed in rather than taken from a token', () => {
    const { design: d, measured } = goodScreen();
    d.tokens = [{ name: 'colour-accent', value: '#2255cc', kind: 'colour' }];
    firstBoard(d).root.children = firstBoard(d).root.children.map((c) => ('tag' in c && c.id === 'cta' ? { ...c, style: { ...c.style, background: '#ff0000' } } : c));
    const hit = checkDesign({ design: d, measured }).find((f) => f.rule === 'stray-value' && f.element === 'cta');
    expect(hit?.level).toBe('advice');
  });

  it('is quiet when the colour is a token', () => {
    const { design: d, measured } = goodScreen();
    d.tokens = [
      { name: 'colour-accent', value: '#2255cc', kind: 'colour' },
      { name: 'colour-paper', value: '#ffffff', kind: 'colour' },
    ];
    firstBoard(d).root.children = firstBoard(d).root.children.map((c) =>
      'tag' in c && c.id === 'cta' ? { ...c, style: { ...c.style, background: 'var(--colour-accent)', color: 'var(--colour-paper)' } } : c,
    );
    expect(checkDesign({ design: d, measured }).filter((f) => f.rule === 'stray-value' && f.element === 'cta')).toEqual([]);
  });
});

describe('empty', () => {
  it('flags a picture slot that has no picture', () => {
    const b = board('e1', 'social', 1080, 1080, [el('ph', 'div', [], { slot: 'Product photo' })]);
    const m = measure('e1', { 'e1-root': box(0, 0, 1080, 1080), ph: box(0, 0, 540, 540) });
    const hit = checkDesign({ design: design([b]), measured: [m] }).find((f) => f.rule === 'empty');
    expect(hit?.level).toBe('fault');
    expect(hit?.text).toContain('Product photo');
  });
});

describe('font', () => {
  it('flags a font that was asked for but not drawn', () => {
    const { design: d, measured } = goodScreen();
    boxes0(measured).title = box(24, 80, 300, 40, { size: 28, colour: 'rgb(17,17,17)', font: 'Times New Roman', lines: 1 });
    const hit = checkDesign({ design: d, measured }).find((f) => f.rule === 'font');
    expect(hit?.level).toBe('fault');
    expect(hit?.text).toContain('Inter');
  });

  it('advises when a design uses more than two font families', () => {
    const b = board('ff', 'screen', 390, 844, [
      el('a', 'p', [txt('A')], { style: { 'font-family': 'Inter', color: '#111111' } }),
      el('b', 'p', [txt('B')], { style: { 'font-family': 'Archivo', color: '#111111' } }),
      el('c', 'p', [txt('C')], { style: { 'font-family': 'Georgia', color: '#111111' } }),
    ]);
    const m = measure('ff', { 'ff-root': box(0, 0, 390, 844), a: box(0, 0, 100, 20, { size: 16, colour: 'rgb(17,17,17)', font: 'Inter', lines: 1 }), b: box(0, 30, 100, 20, { size: 16, colour: 'rgb(17,17,17)', font: 'Archivo', lines: 1 }), c: box(0, 60, 100, 20, { size: 16, colour: 'rgb(17,17,17)', font: 'Georgia', lines: 1 }) });
    expect(checkDesign({ design: design([b]), measured: [m] }).some((f) => f.rule === 'font' && f.level === 'advice')).toBe(true);
  });
});

describe('image', () => {
  it('flags a picture that links to the internet, which the offline preview cannot load', () => {
    const b = board('i1', 'screen', 390, 844, [el('pic', 'img', [], { attrs: { src: 'https://example.com/a.png', alt: 'A' } })]);
    const m = measure('i1', { 'i1-root': box(0, 0, 390, 844), pic: box(0, 0, 100, 100) });
    expect(checkDesign({ design: design([b]), measured: [m] }).some((f) => f.rule === 'image' && f.level === 'fault')).toBe(true);
  });

  it('flags an asset reference with no asset behind it', () => {
    const b = board('i2', 'screen', 390, 844, [el('pic', 'img', [], { attrs: { src: 'asset:gone', alt: 'A' } })]);
    const m = measure('i2', { 'i2-root': box(0, 0, 390, 844), pic: box(0, 0, 100, 100) });
    expect(checkDesign({ design: design([b]), measured: [m] }).some((f) => f.rule === 'image' && f.level === 'fault')).toBe(true);
  });

  it('advises when a picture has no alt text', () => {
    const b = board('i3', 'screen', 390, 844, [el('pic', 'img', [], { attrs: { src: 'data:image/png;base64,AAAA' } })]);
    const m = measure('i3', { 'i3-root': box(0, 0, 390, 844), pic: box(0, 0, 100, 100) });
    expect(checkDesign({ design: design([b]), measured: [m] }).some((f) => f.rule === 'image' && f.level === 'advice')).toBe(true);
  });
});

describe('link', () => {
  it('flags a press that goes to a board which does not exist', () => {
    const { design: d, measured } = goodScreen();
    firstBoard(d).root.children = firstBoard(d).root.children.map((c) => ('tag' in c && c.id === 'cta' ? { ...c, interactions: [{ on: 'press', do: 'go', board: 'nope' }] } : c));
    const hit = checkDesign({ design: d, measured }).find((f) => f.rule === 'link');
    expect(hit?.level).toBe('fault');
    expect(hit?.text).toContain('nope');
  });

  it('advises on a link that goes nowhere', () => {
    const b = board('l1', 'screen', 390, 844, [el('a', 'a', [txt('More')], { attrs: { href: '#' }, style: { color: '#111111' } })]);
    const m = measure('l1', { 'l1-root': box(0, 0, 390, 844), a: box(0, 0, 60, 20, { size: 16, colour: 'rgb(17,17,17)', font: 'Inter', lines: 1 }) });
    expect(checkDesign({ design: design([b]), measured: [m] }).some((f) => f.rule === 'link' && f.level === 'advice')).toBe(true);
  });
});

describe('token references in fonts and paint order', () => {
  it('resolves a font token before comparing the family drawn', () => {
    const { design: d, measured } = goodScreen();
    d.tokens = [{ name: 'font-display', value: 'Inter', kind: 'font' }];
    firstBoard(d).root.children = firstBoard(d).root.children.map((c) =>
      'tag' in c && c.id === 'title' ? { ...c, style: { ...c.style, 'font-family': 'var(--font-display)' } } : c,
    );
    expect(checkDesign({ design: d, measured }).filter((f) => f.rule === 'font' && f.level === 'fault')).toEqual([]);
  });

  it('reads the colour behind text from a band painted over the page before it', () => {
    const b = board('pb', 'slide', 1280, 720, [
      el('band', 'div', [], { style: { background: '#1d1b18' } }),
      el('kick', 'p', [txt('The decision')], { style: { color: '#f7f4ee' } }),
    ]);
    const m = measure('pb', { 'pb-root': box(0, 0, 1280, 720), band: box(0, 0, 1280, 720), kick: box(80, 72, 300, 24, { size: 18, colour: 'rgb(247, 244, 238)', font: 'Arial', lines: 1 }) });
    expect(checkDesign({ design: design([b]), measured: [m] }).filter((f) => f.rule === 'contrast')).toEqual([]);
  });

  it('still reports low contrast when no band covers the text', () => {
    const b = board('pc', 'slide', 1280, 720, [
      el('band', 'div', [], { style: { background: '#1d1b18' } }),
      el('kick', 'p', [txt('The decision')], { style: { color: '#f7f4ee' } }),
    ]);
    const m = measure('pc', { 'pc-root': box(0, 0, 1280, 720), band: box(0, 0, 200, 100), kick: box(80, 400, 300, 24, { size: 18, colour: 'rgb(247, 244, 238)', font: 'Arial', lines: 1 }) });
    expect(checkDesign({ design: design([b]), measured: [m] }).some((f) => f.rule === 'contrast' && f.element === 'kick')).toBe(true);
  });
});
