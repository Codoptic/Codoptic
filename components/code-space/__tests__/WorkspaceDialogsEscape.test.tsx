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

const escape = () => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));

describe('workspace dialogs close on Escape', () => {
  it('FreshStartDialog calls onClose once for Escape and not for other keys', () => {
    const onClose = vi.fn();
    mount(<FreshStartDialog zipSummary={null} error={null} onClose={onClose} onUploadZip={() => undefined} onBrainstorm={() => undefined} />);
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })));
    expect(onClose).not.toHaveBeenCalled();
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stops listening once the dialog is unmounted', () => {
    const onClose = vi.fn();
    mount(<FreshStartDialog zipSummary={null} error={null} onClose={onClose} onUploadZip={() => undefined} onBrainstorm={() => undefined} />);
    act(() => root!.unmount());
    root = createRoot(container!);
    escape();
    expect(onClose).not.toHaveBeenCalled();
  });
});
