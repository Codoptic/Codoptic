import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Diagram } from '@/lib/ir/types';
import { useDiagramStore } from '@/lib/state/store';
import { CanvasItemList } from '../CanvasItemList';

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

const diagram = {
  groups: [{ id: 'g:api', name: 'api', label: 'API layer' }],
  nodes: [
    { id: 'node:db', name: 'db', label: null },
    { id: 'node:web', name: 'web', label: 'Web app' },
  ],
  edges: [],
} as unknown as Diagram;

it('lets a keyboard select a box or group, which the canvas alone cannot do', async () => {
  await act(async () => root.render(<CanvasItemList diagram={diagram} />));
  const names = [...container.querySelectorAll('button')].map((button) => button.textContent);
  expect(names).toEqual(['API layer', 'db', 'Web app']);

  await act(async () => [...container.querySelectorAll('button')][2]!.click());
  expect(useDiagramStore.getState().selection).toEqual({ id: 'node:web', kind: 'node' });

  await act(async () => [...container.querySelectorAll('button')][0]!.click());
  expect(useDiagramStore.getState().selection).toEqual({ id: 'g:api', kind: 'group' });
});

it('stops a press on an item from reaching the canvas, so the canvas does not clear the selection first', async () => {
  await act(async () => root.render(<CanvasItemList diagram={diagram} />));
  let reached = false;
  const seen = () => (reached = true);
  document.body.addEventListener('pointerdown', seen);
  await act(async () => container.querySelector('button')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  document.body.removeEventListener('pointerdown', seen);
  expect(reached).toBe(false);
});
