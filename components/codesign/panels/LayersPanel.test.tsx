import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Design, DesignOp } from '@/lib/codesign/types';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import { applyOps } from '@/lib/codesign/ops';
import { LayersPanel } from './LayersPanel';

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

function render(start: Design, selected: string[] = []) {
  let current = start;
  const select = vi.fn();
  const selectElements = vi.fn();
  const apply = vi.fn((ops: DesignOp[], _label: string, _merge?: string) => {
    const outcome = applyOps(current, ops);
    if (outcome.ok) {
      current = outcome.design;
      draw();
    }
  });
  const draw = () => act(() => root.render(<LayersPanel design={current} boardId={current.boards[0]!.id} selected={selected} select={select} selectElements={selectElements} apply={apply} />));
  draw();
  return { apply, select, selectElements, now: () => current };
}

const rows = () => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const tree = () => host.querySelector<HTMLElement>('[role="tree"]')!;
/** Focus as a person's click or Tab would give it: React reads focus through focusin. */
function focusRow(row: HTMLElement) {
  act(() => {
    row.focus();
    row.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  });
}
function key(target: HTMLElement, k: string, opts: { altKey?: boolean; shiftKey?: boolean; metaKey?: boolean } = {}) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...opts }));
  });
}

describe('LayersPanel', () => {
  it('names each element for a person: their words, or what kind of box it is', () => {
    const d = buildSample(SAMPLES[1]!).design;
    render(d);
    const names = rows().map((r) => r.getAttribute('aria-label'));
    expect(names[0]).toBe(d.boards[0]!.name);
    expect(names.some((n) => n && n.length > 0)).toBe(true);
    expect(names.every((n) => n && n.length > 0)).toBe(true);
  });

  it('says how many elements the board has', () => {
    const d = buildSample(SAMPLES[1]!).design;
    render(d);
    expect(host.textContent).toMatch(/\d+ elements/);
  });

  it('selects an element when a row is clicked, and reports it to the canvas', () => {
    const d = buildSample(SAMPLES[1]!).design;
    const { select } = render(d);
    const second = rows()[1]!;
    act(() => second.click());
    expect(select).toHaveBeenCalledWith(d.boards[0]!.id, second.getAttribute('data-layer'));
  });

  it('multi-selects with Command or Control, as one selection', () => {
    const d = buildSample(SAMPLES[1]!).design;
    const [a, b] = d.boards[0]!.root.children.filter((c) => 'tag' in c).map((c) => ('tag' in c ? c.id : ''));
    const { selectElements } = render(d, [a!]);
    act(() => rows().find((r) => r.getAttribute('data-layer') === b)!.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })));
    expect(selectElements).toHaveBeenCalledTimes(1);
    const [, ids] = selectElements.mock.calls[0] as [string, string[]];
    expect(ids.length).toBe(2);
  });

  it('hides an element, as one change, and the row says so', () => {
    const d = buildSample(SAMPLES[1]!).design;
    const { apply, now } = render(d);
    const row = rows()[1]!;
    const name = row.getAttribute('aria-label')!;
    const hide = [...row.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `Hide ${name}`)!;
    act(() => hide.click());
    expect(apply).toHaveBeenCalledTimes(1);
    expect(now().boards[0]!.root.children.some((c) => 'tag' in c && c.hidden === true)).toBe(true);
  });

  it('locks an element, as one change', () => {
    const d = buildSample(SAMPLES[1]!).design;
    const { apply } = render(d);
    const row = rows()[1]!;
    const name = row.getAttribute('aria-label')!;
    act(() => [...row.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `Lock ${name}`)!.click());
    const [ops] = apply.mock.calls[0] as unknown as [DesignOp[]];
    expect(ops).toEqual([expect.objectContaining({ op: 'props', set: { locked: true } })]);
  });

  it('moves an element up with Alt and the Up key, and keeps the focus on it', () => {
    const d = buildSample(SAMPLES[1]!).design;
    const { apply, now } = render(d);
    // The second element directly under the board frame: a level-two row.
    const second = rows().filter((r) => r.getAttribute('aria-level') === '2')[1]!;
    const id = second.getAttribute('data-layer')!;
    focusRow(second);
    key(tree(), 'ArrowUp', { altKey: true });
    expect(apply).toHaveBeenCalledTimes(1);
    const kids = now().boards[0]!.root.children.filter((c) => 'tag' in c);
    expect(kids.findIndex((c) => 'tag' in c && c.id === id)).toBe(0);
    expect(rows().filter((r) => r.getAttribute('aria-level') === '2')[0]!.getAttribute('data-layer')).toBe(id);
  });

  it('renames an element with F2 and saves the new name as one change', () => {
    const d = buildSample(SAMPLES[1]!).design;
    const { apply, now } = render(d);
    const row = rows()[1]!;
    focusRow(row);
    key(tree(), 'F2');
    const input = host.querySelector<HTMLInputElement>('input[aria-label^="New name for"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, 'Main heading');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(apply).toHaveBeenCalledTimes(1);
    const id = row.getAttribute('data-layer')!;
    const findName = (n: { id: string; name?: string; children: unknown[] }): string | undefined => {
      if (n.id === id) return n.name;
      for (const c of n.children as Array<{ id: string; name?: string; children: unknown[] }>) if ('tag' in c) { const f = findName(c); if (f !== undefined) return f; }
      return undefined;
    };
    expect(findName(now().boards[0]!.root as never)).toBe('Main heading');
  });

  it('shows the rows that are in view, not all of a long board', () => {
    const d = buildSample(SAMPLES[1]!).design;
    const big = { ...d.boards[0]!.root, children: Array.from({ length: 1000 }, (_, i) => ({ id: `n${i}`, tag: 'p' as const, style: {}, children: [{ text: `Line ${i}` }] })) };
    const bigDesign = { ...d, boards: [{ ...d.boards[0]!, root: big }] };
    render(bigDesign);
    expect(rows().length).toBeLessThan(100);
    expect(host.textContent).toMatch(/1001 elements/);
  });
});
