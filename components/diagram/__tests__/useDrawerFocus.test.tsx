import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useDrawerFocus } from '../useDrawerFocus';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

function Page({ open }: { open: boolean }) {
  const drawer = useRef<HTMLElement>(null);
  useDrawerFocus(open, drawer);
  return (
    <>
      <button id="toggle">Show code</button>
      {open && (
        <aside ref={drawer} tabIndex={-1} aria-label="Code">
          <button id="inside">Hide</button>
        </aside>
      )}
    </>
  );
}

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

it('moves focus into a drawer when it opens, and back to the control that opened it when it closes', async () => {
  await act(async () => root.render(<Page open={false} />));
  const toggle = container.querySelector<HTMLButtonElement>('#toggle')!;
  toggle.focus();

  await act(async () => root.render(<Page open />));
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Code');

  await act(async () => root.render(<Page open={false} />));
  expect(document.activeElement).toBe(container.querySelector('#toggle'));
});

it('leaves focus alone when the person has moved it elsewhere before the drawer closes', async () => {
  await act(async () => root.render(<Page open={false} />));
  container.querySelector<HTMLButtonElement>('#toggle')!.focus();
  await act(async () => root.render(<Page open />));

  const elsewhere = document.createElement('button');
  document.body.appendChild(elsewhere);
  elsewhere.focus();
  await act(async () => root.render(<Page open={false} />));
  expect(document.activeElement).toBe(elsewhere);
  elsewhere.remove();
});
