import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PauseAllSwitch } from '../PauseAllSwitch';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe('PauseAllSwitch', () => {
  it('shows the pause made from another window when the page comes back into view', async () => {
    const answers = [{ paused: false }, { paused: true }];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => answers.shift() ?? { paused: true } })));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(<PauseAllSwitch />));
    await flush();
    expect(container.textContent).toContain('Pause runs and schedules');

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();
    expect(container.textContent).toContain('Carry on');
    expect(container.textContent).toContain('Everything is paused');
  });

  it('offers Try again when the state cannot be read', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
    vi.stubGlobal('fetch', fetchMock);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(<PauseAllSwitch />));
    await flush();
    const retry = Array.from(container.querySelectorAll('button')).find((button) => /try again/i.test(button.getAttribute('aria-label') ?? button.textContent ?? ''));
    expect(retry).toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => retry!.click());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
