// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Choose } from '../Thread';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function render(node: React.ReactElement): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(node));
  return container;
}

describe('a single choice', () => {
  it('is a button as wide as its words, with a clear hover and focus', () => {
    const onChoose = vi.fn();
    const box = render(<Choose choices={{ options: ['Put it back'], multi: false }} onChoose={onChoose} />);
    const button = [...box.querySelectorAll('button')].find((item) => item.textContent === 'Put it back')!;
    expect(button.className).toContain('self-start');
    expect(button.className.split(' ')).not.toContain('w-full');
    expect(button.className).toMatch(/hover:bg-accent/);
    expect(button.className).toMatch(/focus-visible:ring-2/);
    act(() => button.click());
    expect(onChoose).toHaveBeenCalledWith('Put it back');
  });

  it('keeps the same look for each option, one under the other', () => {
    const box = render(<Choose choices={{ options: ['Tidy up', 'Change something'], multi: false }} />);
    const buttons = [...box.querySelectorAll('button')].filter((item) => item.textContent !== 'or type your own');
    expect(buttons.map((item) => item.textContent)).toEqual(['Tidy up', 'Change something']);
    for (const button of buttons) expect(button.className).toContain('self-start');
  });
});
