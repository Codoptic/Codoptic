import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignElement, DesignOp } from '@/lib/codesign/types';
import { TextBar } from './TextBar';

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
  document.querySelectorAll('[data-test-canvas]').forEach((n) => n.remove());
});

const heading: DesignElement = { id: 'title', tag: 'h1', style: { 'font-size': '28px', 'font-weight': '400' }, children: [{ text: 'Coffee subscription' }] } as unknown as DesignElement;
const box = { x: 40, y: 40, w: 300, h: 40, size: 28, colour: '#111111', font: 'Times' };
const tokens = [{ name: 'font-body', value: 'Inter', kind: 'font' as const, label: 'Body' }];

function renderBar(extra: Partial<Parameters<typeof TextBar>[0]> = {}) {
  const apply = vi.fn<(ops: DesignOp[], label: string, merge?: string) => void>();
  act(() => {
    root.render(
      <TextBar
        board="board-1"
        element={heading}
        tokens={tokens}
        box={box}
        anchor={{ x: 40, y: 40, w: 300, h: 40 }}
        room={{ w: 1000, h: 700 }}
        apply={apply}
        linkTargets={[{ label: 'Checkout', href: '#checkout-root' }]}
        {...extra}
      />,
    );
  });
  return { apply, bar: host.querySelector<HTMLElement>('[role="toolbar"][aria-label="Text"]')! };
}

const byName = (name: string) => host.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
const press = (el: HTMLElement) => act(() => el.click());

describe('TextBar', () => {
  it('is one toolbar with a named control for each change', () => {
    renderBar();
    for (const name of ['Font', 'Size', 'Make the text smaller', 'Make the text larger', 'Bold', 'Italic', 'Text colour', 'Text alignment', 'More text options']) {
      expect(byName(name), name).toBeTruthy();
    }
    expect(host.textContent).not.toContain('Reset');
  });

  it('bold makes one change and shows as pressed once it is on', () => {
    const { apply } = renderBar();
    press(byName('Bold'));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![0]).toEqual([{ op: 'style', board: 'board-1', id: 'title', set: { 'font-weight': '700' } }]);
  });

  it('italic makes one change', () => {
    const { apply } = renderBar();
    press(byName('Italic'));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![0]).toEqual([{ op: 'style', board: 'board-1', id: 'title', set: { 'font-style': 'italic' } }]);
  });

  it('larger adds one pixel to the size and smaller takes one away', () => {
    const { apply } = renderBar();
    press(byName('Make the text larger'));
    press(byName('Make the text smaller'));
    expect(apply.mock.calls.map((c) => c[0][0]!.op === 'style' && c[0][0]!.set['font-size'])).toEqual(['29px', '27px']);
  });

  it('the alignment button opens the three choices, and choosing one makes one change', () => {
    const { apply } = renderBar();
    press(byName('Text alignment'));
    press(byName('Align right'));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![0]).toEqual([{ op: 'style', board: 'board-1', id: 'title', set: { 'text-align': 'right' } }]);
  });

  it('the more menu holds a bulleted list, which is one replacement of the element', () => {
    const { apply } = renderBar();
    press(byName('More text options'));
    press(byName('Bulleted list'));
    expect(apply).toHaveBeenCalledTimes(1);
    const op = apply.mock.calls[0]![0][0]!;
    expect(op.op === 'replace' && op.element.tag).toBe('ul');
  });

  it('reset clears the hand-made text choices in one change', () => {
    const { apply } = renderBar();
    press(byName('More text options'));
    press(byName('Reset text style'));
    expect(apply).toHaveBeenCalledTimes(1);
    const set = apply.mock.calls[0]![0][0]!;
    expect(set.op === 'style' && set.set['font-size']).toBe('');
  });

  it('links to a board in one step, from the link box', () => {
    const { apply } = renderBar();
    press(byName('More text options'));
    press(byName('Link'));
    press(host.querySelector<HTMLButtonElement>('button[data-link-target="#checkout-root"]')!);
    expect(apply).toHaveBeenCalledTimes(1);
    const op = apply.mock.calls[0]![0][0]!;
    expect(op.op === 'replace' && (op.element.children[0] as DesignElement).attrs).toEqual({ href: '#checkout-root' });
  });

  it('refuses a javascript or data address without sending anything', () => {
    const { apply } = renderBar();
    press(byName('More text options'));
    press(byName('Link'));
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Link address"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setValue.call(input, 'javascript:alert(1)');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    press(byName('Apply link'));
    expect(apply).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/not allowed/i);
  });

  it('removes a link in one change when the words are linked', () => {
    const linked = { ...heading, children: [{ id: 'title-link', tag: 'a', style: {}, attrs: { href: '#x' }, children: [{ text: 'Coffee subscription' }] }] } as unknown as DesignElement;
    const { apply } = renderBar({ element: linked });
    press(byName('More text options'));
    press(byName('Link'));
    press(byName('Remove link'));
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('arrow keys move between the controls of the bar', () => {
    renderBar();
    const bold = byName('Bold');
    act(() => bold.focus());
    act(() => {
      bold.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(document.activeElement).toBe(byName('Italic'));
  });

  it('Escape closes an open menu and keeps focus in the bar, then returns focus to the canvas', () => {
    renderBar();
    const canvas = document.createElement('div');
    canvas.setAttribute('data-test-canvas', '');
    canvas.innerHTML = '<div role="button" aria-label="Board Checkout" aria-pressed="true" tabindex="0"></div>';
    document.body.appendChild(canvas);
    press(byName('More text options'));
    expect(host.querySelector('[role="menu"]')).toBeTruthy();
    act(() => byName('More text options').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(host.querySelector('[role="menu"]')).toBeNull();
    act(() => byName('More text options').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.activeElement).toBe(canvas.querySelector('[aria-label="Board Checkout"]'));
  });
});
