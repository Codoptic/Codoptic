import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Conversation } from '../Conversation';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root;
let host: HTMLDivElement;
let grow: () => void = () => undefined;
const toEnd = vi.fn();
const base = { name: 'Tic', entries: [{ id: 'm1', role: 'tic', text: 'Hello.', at: 1 }], approvals: [], pending: [] as Array<{ id: string; text: string }>, queued: [], live: null, busy: false, slow: false, answering: null, now: 2, greeting: 'Good morning', face: { state: 'idle', colour: 'blue', look: 'round' } };
const show = (props: Partial<typeof base> = {}) => act(async () => root.render(React.createElement(Conversation as never, { ...base, ...props } as never)));

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { constructor(run: () => void) { grow = run; } observe() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = toEnd;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await show();
  const box = host.querySelector<HTMLElement>('.overflow-y-auto')!;
  Object.defineProperties(box, { scrollHeight: { value: 2_000, configurable: true }, clientHeight: { value: 500, configurable: true } });
  toEnd.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const scrollTo = (top: number) => act(async () => {
  const box = host.querySelector<HTMLElement>('.overflow-y-auto')!;
  box.scrollTop = top;
  box.dispatchEvent(new Event('scroll', { bubbles: true }));
});

it('stays at the newest words when a diagram takes its height late', async () => {
  await scrollTo(1_490);
  await act(async () => grow());
  expect(toEnd).toHaveBeenCalled();
});

it('leaves someone who scrolled up where they are, until they send something', async () => {
  await scrollTo(1_490);
  await scrollTo(300);
  toEnd.mockClear();
  await act(async () => grow());
  expect(toEnd).not.toHaveBeenCalled();
  await show({ pending: [{ id: 'p', text: 'And this?' }] });
  expect(toEnd).toHaveBeenCalled();
});
