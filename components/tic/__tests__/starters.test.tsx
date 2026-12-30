// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Starters } from '../Starters';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('Tic starters', () => {
  it('fills the box for a starter, with a tooltip, and sends nothing until the person does', () => {
    const onFill = vi.fn();
    const onSend = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<Starters settings={{ apple: { on: true }, google: { on: true } } as never} onFill={onFill} onSend={onSend} onSettings={vi.fn()} />);
    });
    const button = (label: string) => Array.from(container!.querySelectorAll('button')).find((item) => item.textContent?.includes(label)) as HTMLButtonElement;
    const press = (label: string) => act(() => button(label)?.click());

    press('Remind me to pay the power bill on Friday.');
    expect(onFill).toHaveBeenCalledWith('Remind me to pay the power bill on Friday.');
    expect(button('Remind me to pay the power bill on Friday.').title).toContain('Puts this in the box');

    press('Send me a morning brief');
    expect(onFill).toHaveBeenCalledWith('Send me a morning brief every weekday at 7:30.');

    press('Look something up');
    expect(onFill).toHaveBeenCalledWith('Look up ');
    expect(onSend).not.toHaveBeenCalled();
  });
});
