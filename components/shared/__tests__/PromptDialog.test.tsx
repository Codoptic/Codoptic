import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PromptDialog } from '../PromptDialog';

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

const button = (text: string) => [...document.querySelectorAll('button')].find((item) => item.textContent === text)!;
const input = () => document.querySelector<HTMLInputElement>('#codoptic-prompt-dialog-input')!;
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
const escape = () => act(async () => document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true })));

it('closes at once on Escape when nothing was typed', async () => {
  const cancel = vi.fn();
  await act(async () => root.render(<PromptDialog open title="Rename" defaultValue="Plan" onConfirm={() => undefined} onCancel={cancel} />));
  await escape();
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('asks before Escape throws away typed text, and keeps it when the person chooses to keep editing', async () => {
  const cancel = vi.fn();
  await act(async () => root.render(<PromptDialog open title="Rename" defaultValue="Plan" onConfirm={() => undefined} onCancel={cancel} />));
  await type('Plan v2');
  await escape();
  expect(cancel).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Discard what you typed?');

  await act(async () => button('Keep editing').click());
  expect(input().value).toBe('Plan v2');
  expect(cancel).not.toHaveBeenCalled();
});

it('discards the typed text when the person confirms it', async () => {
  const cancel = vi.fn();
  await act(async () => root.render(<PromptDialog open title="Rename" defaultValue="Plan" onConfirm={() => undefined} onCancel={cancel} />));
  await type('Plan v2');
  await escape();
  await act(async () => button('Discard').click());
  expect(cancel).toHaveBeenCalledTimes(1);
});
