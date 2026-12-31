import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeybindingsDialog } from '../CommandDialogs';
import { SHORTCUTS } from '@/lib/code-space/client/shortcuts';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
});

describe('the keybindings list', () => {
  it('gives every shortcut its own React key, so two rows with the same keys (Esc, Esc) do not warn', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(<KeybindingsDialog onClose={() => undefined} />));

    const duplicateKeyWarnings = errors.mock.calls.filter((args) => String(args[0]).includes('same key'));
    expect(SHORTCUTS.filter((item) => item.keys === 'Esc')).toHaveLength(2);
    expect(duplicateKeyWarnings).toEqual([]);
    expect(container.querySelectorAll('li')).toHaveLength(SHORTCUTS.length);
  });
});
