import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AlertDialog } from '../AlertDialog';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('closes on Enter, but not on the Enter that finishes an input-method composition', async () => {
  const close = vi.fn();
  await act(async () => root.render(<AlertDialog open title="Saved" message="Done." onClose={close} />));

  // A key press that only ends a composition must not dismiss the message.
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
  });
  expect(close).not.toHaveBeenCalled();

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  });
  expect(close).toHaveBeenCalledTimes(1);
});
