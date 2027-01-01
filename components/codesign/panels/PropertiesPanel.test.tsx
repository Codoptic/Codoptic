import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Design, DesignElement, DesignOp } from '@/lib/codesign/types';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import { applyOps } from '@/lib/codesign/ops';
import { blankBoard } from '@/lib/codesign/template';
import { PropertiesPanel, type Selection } from './PropertiesPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** A real-looking design: the landing sample, with its first board. */
function landing(): { design: Design; board: string; children: DesignElement[] } {
  const { design } = buildSample(SAMPLES[1]!);
  const board = design.boards[0]!;
  const children = board.root.children.filter((c): c is DesignElement => 'tag' in c);
  return { design, board: board.id, children };
}

/** Renders the panel. Each change is applied to the design as the app does, and the panel is shown the result. */
function renderPanel(design: Design, selection: Selection | null) {
  let current = design;
  const apply = vi.fn((ops: DesignOp[], _label: string, _merge?: string) => {
    const outcome = applyOps(current, ops);
    if (outcome.ok) {
      current = outcome.design;
      draw();
    }
  });
  const draw = () => act(() => root.render(<PropertiesPanel design={current} designId="abcdef0123456789" selection={selection} apply={apply} />));
  draw();
  return apply;
}

const field = (id: string) => host.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)!;

function typeInto(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function key(input: HTMLElement, k: string, shiftKey = false) {
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true }));
  });
}
function leave(input: HTMLElement) {
  act(() => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
}

describe('PropertiesPanel', () => {
  it('lays out X, Y, Width and Height in a two-column grid, so Reset does not run into the next label at the normal panel width', () => {
    const { design, board, children } = landing();
    renderPanel(design, { board, ids: [children[0]!.id] });
    const width = host.querySelector('#prop-w')!;
    const grid = width.closest('.grid')!;
    expect(grid.className).toContain('grid-cols-2');
    expect(grid.querySelectorAll('input, [id^="prop-"]').length).toBeGreaterThanOrEqual(4);
  });

  it('says what to do when nothing is selected', () => {
    const { design } = landing();
    renderPanel(design, null);
    expect(host.textContent).toContain('Select an element on a board to see its properties.');
  });

  it('shows the groups for an element, with a name a person understands', () => {
    const { design, board, children } = landing();
    renderPanel(design, { board, ids: [children[0]!.id] });
    const headings = [...host.querySelectorAll('h3')].map((h) => h.textContent);
    // A row has layout and a fill; its border, corners, shadow and opacity sit under More, and words are not offered for a box.
    expect(headings).toEqual(expect.arrayContaining(['Position and size', 'Layout', 'Fill']));
    expect(headings).not.toContain('Text');
    const more = host.querySelector('details');
    expect(more?.querySelector('summary')?.textContent).toBe('More');
    expect(more?.querySelector('#prop-radius')).toBeTruthy();
    expect(more?.querySelector('#prop-shadow')).toBeTruthy();
  });

  it('types a value and applies it as one change', () => {
    const { design, board, children } = landing();
    const apply = renderPanel(design, { board, ids: [children[0]!.id] });
    const gap = field('prop-gap') as HTMLInputElement;
    typeInto(gap, '20px');
    key(gap, 'Enter');
    expect(apply).toHaveBeenCalledTimes(1);
    const [ops, label] = apply.mock.calls[0] as [DesignOp[], string];
    expect(label).toBe('Changed gap');
    expect(ops).toEqual([{ op: 'style', board, id: children[0]!.id, set: { gap: '20px' } }]);
  });

  it('steps a number with the arrow keys, ten at a time with Shift, as one History step', () => {
    const { design, board, children } = landing();
    const el = children[0]!;
    const withGap = { ...design, boards: design.boards.map((b) => (b.id === board ? { ...b, root: { ...b.root, children: b.root.children.map((c) => ('tag' in c && c.id === el.id ? { ...c, style: { ...c.style, gap: '8px' } } : c)) } } : b)) };
    const apply = renderPanel(withGap, { board, ids: [el.id] });
    const gap = field('prop-gap') as HTMLInputElement;
    key(gap, 'ArrowUp');
    key(gap, 'ArrowUp', true);
    const calls = apply.mock.calls as Array<[DesignOp[], string, string | undefined]>;
    expect((calls[0]![0][0] as { set: Record<string, string> }).set).toEqual({ gap: '9px' });
    expect((calls[1]![0][0] as { set: Record<string, string> }).set).toEqual({ gap: '19px' });
    expect(calls[0]![2]).toBe(calls[1]![2]);
    expect(calls[0]![2]).toMatch(/^arrow:/);
  });

  it('says Mixed when the selected elements differ, and sets one value on all of them', () => {
    const { design, board, children } = landing();
    const [a, b] = children as [DesignElement, DesignElement];
    const mixed = { ...design, boards: design.boards.map((x) => (x.id === board ? { ...x, root: { ...x.root, children: x.root.children.map((c) => ('tag' in c && c.id === a.id ? { ...c, style: { ...c.style, gap: '8px' } } : 'tag' in c && c.id === b.id ? { ...c, style: { ...c.style, gap: '4px' } } : c)) } } : x)) };
    const apply = renderPanel(mixed, { board, ids: [a.id, b.id] });
    const gap = field('prop-gap') as HTMLInputElement;
    expect(gap.placeholder).toBe('Mixed');
    expect(gap.value).toBe('');
    typeInto(gap, '12px');
    leave(gap);
    const ops = (apply.mock.calls[0] as unknown as [DesignOp[]])[0];
    expect(ops.map((o) => (o as { id: string }).id).sort()).toEqual([a.id, b.id].sort());
  });

  it('shows the token name for a token value, and Reset clears it', () => {
    const { design, board, children } = landing();
    const el = children[0]!;
    const accent = design.tokens.find((t) => t.name === 'colour-accent')!;
    const tokens = design.tokens.map((t) => (t.name === 'colour-accent' ? { ...t, label: 'Accent' } : t));
    const withToken = { ...design, tokens, boards: design.boards.map((b) => (b.id === board ? { ...b, root: { ...b.root, children: b.root.children.map((c) => ('tag' in c && c.id === el.id ? { ...c, style: { ...c.style, 'background-color': 'var(--colour-accent)' } } : c)) } } : b)) };
    const apply = renderPanel(withToken, { board, ids: [el.id] });
    const fill = host.querySelector('section[aria-label="Fill"]')!;
    const palette = fill.querySelector<HTMLButtonElement>(`button[aria-label="Use Accent (${accent.value})"]`);
    expect(palette?.getAttribute('aria-pressed')).toBe('true');
    // Reset clears the value set by hand, so the element draws its design colour again.
    const reset = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Reset Fill colour');
    expect(reset).toBeTruthy();
    act(() => reset!.click());
    expect((apply.mock.calls[0] as [DesignOp[], string])[0]).toEqual([{ op: 'style', board, id: el.id, set: { 'background-color': '' } }]);
    expect(accent.value).toBeTruthy();
  });

  it('disables the fields of a locked element', () => {
    const { design, board, children } = landing();
    const el = children[0]!;
    const locked = { ...design, boards: design.boards.map((b) => (b.id === board ? { ...b, root: { ...b.root, children: b.root.children.map((c) => ('tag' in c && c.id === el.id ? { ...c, locked: true } : c)) } } : b)) };
    renderPanel(locked, { board, ids: [el.id] });
    expect((field('prop-x') as HTMLInputElement).disabled).toBe(true);
    expect(host.textContent).toContain('Locked');
  });

  it('shows the picture and link groups only for pictures and links', () => {
    const { design, board } = landing();
    const page = design.boards[0]!.root;
    renderPanel(design, { board, ids: [page.id] });
    expect(host.querySelector('section[aria-label="Picture"]')).toBeNull();
    expect(host.querySelector('section[aria-label="Link"]')).toBeNull();
  });

  it('shows X and Y once, with the drawn position as the value, and moves the element to the typed position', () => {
    const { design, board, children } = landing();
    const target = children[0]!;
    const measured = { [board]: { [target.id]: { x: 120, y: 40, w: 200, h: 50, scrollW: 0, scrollH: 0 } } };
    const apply = vi.fn();
    act(() => root.render(<PropertiesPanel design={design} designId="abcdef0123456789" selection={{ board, ids: [target.id] }} measured={measured} apply={apply} />));
    expect(field('prop-x').value).toBe('120px');
    expect(field('prop-y').value).toBe('40px');
    // One label and no letter inside the box.
    expect(field('prop-x').parentElement!.querySelector('span')).toBeNull();
    typeInto(field('prop-x') as HTMLInputElement, '150');
    key(field('prop-x'), 'Enter');
    const [ops] = apply.mock.calls[0] as unknown as [DesignOp[]];
    expect(ops[0]!.op).toBe('style');
    expect((ops[0] as { set: Record<string, string> }).set.transform).toContain('translate(30px');
  });

  it('makes a press to a screen by hand as one change to the element, the same shape the agent writes', () => {
    const { design, board, children } = landing();
    const target = children[0]!;
    const next = blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1');
    design.boards.push({ ...next, id: 'board-prices', name: 'Prices' });
    const apply = renderPanel(design, { board, ids: [target.id] });
    choose(host.querySelector('select[aria-label="When pressed"]') as HTMLSelectElement, 'go');
    choose(host.querySelector('select[aria-label="Screen"]') as HTMLSelectElement, 'board-prices');
    addPress();
    const [ops] = apply.mock.calls[0] as unknown as [DesignOp[]];
    expect(ops).toEqual([{ op: 'props', board, id: target.id, set: { interactions: [{ on: 'press', do: 'go', board: 'board-prices' }] } }]);
    expect(host.textContent).toContain('When pressed: Go to Prices');
  });

  it('says why a press cannot be added yet, and adds nothing', () => {
    const { design, board, children } = landing();
    const apply = renderPanel(design, { board, ids: [children[0]!.id] });
    choose(host.querySelector('select[aria-label="When pressed"]') as HTMLSelectElement, 'go');
    addPress();
    expect(apply).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Choose the screen to go to.');
  });

  it('turns an element by a rotation field, as one style change', () => {
    const { design, board, children } = landing();
    const target = children[0]!;
    const apply = renderPanel(design, { board, ids: [target.id] });
    typeInto(host.querySelector('#prop-rotate') as HTMLInputElement, '45deg');
    key(host.querySelector('#prop-rotate')!, 'Enter');
    const [ops] = apply.mock.calls[0] as unknown as [DesignOp[]];
    expect(ops).toEqual([{ op: 'style', board, id: target.id, set: { rotate: '45deg' } }]);
  });

  it('puts a selected screen at a preset size, the screen and its paper together', () => {
    const { design, board } = landing();
    const root = design.boards[0]!.root;
    const apply = renderPanel(design, { board, ids: [root.id] });
    choose(host.querySelector('#prop-board-size') as HTMLSelectElement, 'phone');
    const [ops] = apply.mock.calls[0] as unknown as [DesignOp[]];
    expect(ops[0]).toEqual({ op: 'board.set', board, set: { w: 390, h: 844, kind: 'screen' } });
    expect(ops[1]).toEqual({ op: 'style', board, id: root.id, set: { width: '390px', height: '844px' } });
  });

  it('shows the contrast of a text colour beside its field, and says nothing when the background is unknown', () => {
    const { design, board, children } = landing();
    const words = children.find((c) => c.children.some((x) => 'text' in x)) ?? children.flatMap((c) => c.children).find((c): c is DesignElement => 'tag' in c && c.children.some((x) => 'text' in x))!;
    words.style.color = '#999999';
    const measured = { [board]: { [words.id]: { x: 0, y: 0, w: 100, h: 20, scrollW: 0, scrollH: 0, behind: '#ffffff' } } };
    act(() => root.render(<PropertiesPanel design={design} designId="abcdef0123456789" selection={{ board, ids: [words.id] }} measured={measured} apply={vi.fn()} />));
    expect(host.querySelector('[data-contrast]')?.textContent).toBe('Contrast 2.8:1 on its background. Too low to read; small text needs 4.5:1.');
    act(() => root.render(<PropertiesPanel design={design} designId="abcdef0123456789" selection={{ board, ids: [words.id] }} apply={vi.fn()} />));
    expect(host.querySelector('[data-contrast]')).toBeNull();
  });
  it('does not keep one element\'s show-only-when rule on another element selected after it', () => {
    const { design, board, children } = landing();
    const first = children[0]!;
    const second = children[1]!;
    first.when = { state: 'tab', is: 'prices' };
    const apply = vi.fn();
    act(() => root.render(<PropertiesPanel design={design} designId="abcdef0123456789" selection={{ board, ids: [first.id] }} apply={apply} />));
    expect((host.querySelector('input[aria-label="Shows when state"]') as HTMLInputElement).value).toBe('tab');
    act(() => root.render(<PropertiesPanel design={design} designId="abcdef0123456789" selection={{ board, ids: [second.id] }} apply={apply} />));
    expect((host.querySelector('input[aria-label="Shows when state"]') as HTMLInputElement).value).toBe('');
  });
});

function choose(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function addPress() {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Add press') as HTMLButtonElement;
  act(() => button.click());
}
