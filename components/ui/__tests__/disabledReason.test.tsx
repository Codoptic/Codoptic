import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IconButton } from '../Button';
import { Undo2 } from 'lucide-react';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('a disabled icon button that has a tip', () => {
  it('stays in the keyboard order and does not act, so its tip can say why it is off', () => {
    const onClick = vi.fn();
    const el = render(<IconButton icon={Undo2} label="Undo" tip="Nothing to undo yet" disabled onClick={onClick} />);
    const button = el.querySelector('button')!;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    act(() => button.click());
    expect(onClick).not.toHaveBeenCalled();
  });

  it('is disabled as usual when it has no tip', () => {
    const onClick = vi.fn();
    const el = render(<IconButton icon={Undo2} label="Undo" disabled onClick={onClick} />);
    expect(el.querySelector('button')!.disabled).toBe(true);
  });
});
