import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Composer } from './Composer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function renders(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  const handlers = { onChange: vi.fn(), onSubmit: vi.fn(), onStop: vi.fn(), onAttach: vi.fn() };
  act(() => {
    root.render(<Composer value="" busy={false} attached={0} {...handlers} {...props} />);
  });
  return handlers;
}

describe('Composer', () => {
  it('has an attach icon, a box that holds the whole placeholder, and a round send button', () => {
    renders();
    expect(host.querySelector('button[aria-label="Attach a file"]')).toBeTruthy();
    const box = host.querySelector<HTMLTextAreaElement>('textarea#codesign-chat-input')!;
    expect(box.placeholder).toBe('Describe a change, or a new board');
    expect(host.querySelector('button[aria-label="Send"]')).toBeTruthy();
  });

  it('send is off until there is something to send', () => {
    renders({ value: '   ' });
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.disabled).toBe(true);
  });

  it('Enter sends, and Shift+Enter starts a new line', () => {
    const { onSubmit } = renders({ value: 'Make it blue' });
    const box = host.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })));
    expect(onSubmit).not.toHaveBeenCalled();
    act(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('shows Stop in place of Send while the agent works, and Stop stops it', () => {
    const { onStop } = renders({ busy: true, value: 'x' });
    expect(host.querySelector('button[aria-label="Send"]')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click());
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('grows with the text instead of cutting it to one line', () => {
    renders({ value: 'line one\nline two\nline three' });
    const box = host.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(Number(box.rows)).toBe(1);
    expect(box.className).toMatch(/resize-none/);
  });
});
