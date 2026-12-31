import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TextEditor } from './TextEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const base = { at: { x: 0, y: 0 }, size: { w: 200, h: 40 }, onCommit: vi.fn(), onCancel: vi.fn() };

describe('TextEditor', () => {
  it('selects the stand-in words when asked, so the first key replaces them', () => {
    act(() => root.render(<TextEditor {...base} text="Text" selectAll />));
    const field = host.querySelector('textarea') as HTMLTextAreaElement;
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 4]);
  });

  it('puts the caret at the end of the words when nothing is selected', () => {
    act(() => root.render(<TextEditor {...base} text="Hello" />));
    const field = host.querySelector('textarea') as HTMLTextAreaElement;
    expect([field.selectionStart, field.selectionEnd]).toEqual([5, 5]);
  });
});
