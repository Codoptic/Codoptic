import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FreshStartDialog } from '../workspace/WorkspaceDialogs';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function mount(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(element));
}

// The browser turns Escape into the dialog's own cancel event.
const escape = () => act(() => void document.querySelector('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true })));

describe('workspace dialogs', () => {
  it('close once on Escape, and open as a modal dialog with a name', () => {
    const onClose = vi.fn();
    mount(<FreshStartDialog zipSummary={null} error={null} onClose={onClose} onUploadZip={() => undefined} onBrainstorm={() => undefined} />);
    const dialog = document.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('Start something new');
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
