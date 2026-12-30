import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unifiedDiff } from '@/lib/code-space/lineDiff';
import { DiffView } from '../DiffView';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const diff = unifiedDiff('src/a.ts', 'a\nb\nc\n', 'a\nB\nc\n');
let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function mount(onNote: (rows: Array<{ line: number; text: string }>) => void) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<DiffView diff={diff} name="src/a.ts" onNote={onNote} />));
  return container;
}

const key = (target: Element, init: KeyboardEventInit) => act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })));

describe('diff view: comment on changed lines', () => {
  it('picks a range with the keyboard: arrows move, Shift extends, Enter comments', () => {
    const onNote = vi.fn();
    const el = mount(onNote);
    const table = el.querySelector('[role="table"]') as HTMLElement;
    expect(table.tabIndex).toBe(0);
    key(table, { key: 'ArrowDown' });
    key(table, { key: 'ArrowDown', shiftKey: true });
    key(table, { key: 'Enter' });
    expect(onNote).toHaveBeenCalledWith([{ line: 1, text: 'a' }, { line: 2, text: 'b' }]);
  });

  it('leaves the picking with Escape, so Enter then does nothing', () => {
    const onNote = vi.fn();
    const el = mount(onNote);
    const table = el.querySelector('[role="table"]') as HTMLElement;
    key(table, { key: 'ArrowDown' });
    key(table, { key: 'Escape' });
    key(table, { key: 'Enter' });
    expect(onNote).not.toHaveBeenCalled();
  });

  it('a press and drag over several rows picks them all', () => {
    const onNote = vi.fn();
    const el = mount(onNote);
    const rows = el.querySelectorAll('[role="row"]');
    act(() => void rows[2]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    act(() => void rows[3]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    act(() => void window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
    expect(onNote).toHaveBeenCalledWith([{ line: 2, text: 'B' }, { line: 3, text: 'c' }]);
  });

  it('a plain click on one line comments on that line only', () => {
    const onNote = vi.fn();
    const el = mount(onNote);
    const rows = el.querySelectorAll('[role="row"]');
    act(() => void rows[1]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    act(() => void window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
    expect(onNote).toHaveBeenCalledWith([{ line: 2, text: 'b' }]);
  });
});
