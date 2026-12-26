import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueuedMessages } from '../QueuedMessages';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const MESSAGES = [
  { id: 'm1', text: 'also add tests' },
  { id: 'm2', text: 'then update the README' },
];

function render(props: Partial<React.ComponentProps<typeof QueuedMessages>> = {}) {
  const onEdit = vi.fn(async () => ({ ok: true }) as { ok: boolean; error?: string; gone?: boolean });
  const onRemove = vi.fn(async () => ({ ok: true }) as { ok: boolean; error?: string; gone?: boolean });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<QueuedMessages messages={MESSAGES} onEdit={onEdit} onRemove={onRemove} {...props} />));
  return { onEdit, onRemove, container };
}

const button = (label: RegExp) => Array.from(container!.querySelectorAll('button')).find((b) => label.test(b.getAttribute('aria-label') ?? b.textContent ?? ''));
const click = async (element: Element | undefined) => {
  await act(async () => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};
function type(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('QueuedMessages', () => {
  it('renders nothing when no message waits', () => {
    const { container } = render({ messages: [] });
    expect(container.textContent).toBe('');
  });

  it('lists each waiting message in order, with a note about when they are sent', () => {
    const { container } = render();
    expect(container.textContent).toContain('also add tests');
    expect(container.textContent!.indexOf('also add tests')).toBeLessThan(container.textContent!.indexOf('then update the README'));
    expect(container.textContent).toMatch(/after its current step/i);
  });

  it('edits a message in place and saves the new text', async () => {
    const { onEdit, container } = render();
    await click(button(/edit queued message: also add tests/i));
    const box = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(box.value).toBe('also add tests');
    type(box, 'also add tests for the parser');
    await click(button(/^save/i));
    expect(onEdit).toHaveBeenCalledWith('m1', 'also add tests for the parser');
    expect(container.querySelector('textarea')).toBeNull();
  });

  it('cancels an edit without calling the server, and does not save an empty message', async () => {
    const { onEdit, container } = render();
    await click(button(/edit queued message: also add tests/i));
    type(container.querySelector('textarea') as HTMLTextAreaElement, 'changed');
    await click(button(/^cancel/i));
    expect(onEdit).not.toHaveBeenCalled();
    expect(container.textContent).toContain('also add tests');
    await click(button(/edit queued message: also add tests/i));
    type(container.querySelector('textarea') as HTMLTextAreaElement, '   ');
    expect((button(/^save/i) as HTMLButtonElement).disabled).toBe(true);
  });

  it('removes a message after an undo window, and Undo keeps it queued', async () => {
    vi.useFakeTimers();
    try {
      const { onRemove } = render();
      await click(button(/remove queued message: then update the readme/i));
      // Held back at once, with Undo, and not yet sent to the agent.
      expect(container!.textContent).not.toContain('then update the README');
      expect(onRemove).not.toHaveBeenCalled();
      await click(button(/^undo$/i));
      await act(async () => { vi.advanceTimersByTime(6000); });
      expect(onRemove).not.toHaveBeenCalled();
      expect(container!.textContent).toContain('then update the README');
      await click(button(/remove queued message: then update the readme/i));
      await act(async () => { vi.advanceTimersByTime(5000); });
      expect(onRemove).toHaveBeenCalledWith('m2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when the agent already read the message, and keeps the edit open on another failure', async () => {
    const gone = render({ onEdit: vi.fn(async () => ({ ok: false, gone: true, error: 'gone' })) });
    await click(button(/edit queued message: also add tests/i));
    await click(button(/^save/i));
    expect(gone.container.textContent).toMatch(/already read this message/i);
    act(() => root?.unmount());
    container?.remove();
    const failed = render({ onEdit: vi.fn(async () => ({ ok: false, error: 'offline' })) });
    await click(button(/edit queued message: also add tests/i));
    await click(button(/^save/i));
    expect(failed.container.querySelector('textarea')).not.toBeNull();
    expect(failed.container.textContent).toContain('offline');
  });
});
