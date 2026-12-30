// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { KeyNote } from '../ModelsSettings';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function render(element: React.ReactElement): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(element));
  return container;
}

describe('the key status line in Settings > Models', () => {
  it('says the saved key is used, and keeps the file name in the tooltip', () => {
    const host = render(<KeyNote status="key-set" checkedWhen="9:00" ok={false} />);
    const line = host.querySelector('p');
    expect(line?.textContent).toBe('Your saved key is used.');
    expect(line?.getAttribute('title')).toBe('Saved in .env.local on this Mac.');
  });

  it('asks for a key without naming the file in the words shown', () => {
    const host = render(<KeyNote status="needs-key" checkedWhen="9:00" ok={false} />);
    const line = host.querySelector('p');
    expect(line?.textContent).toBe('No saved key yet. Type one here.');
    expect(line?.textContent).not.toContain('.env.local');
    expect(line?.getAttribute('title')).toBe('The server reads a key from .env.local on this Mac.');
  });
});
