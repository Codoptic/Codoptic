// @vitest-environment happy-dom
/** The Undo line after a memory change: offered for the time the server gives, one press, and gone when the time is up. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UndoNotice } from '@/components/ui/UndoNotice';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const undoButton = () => Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === 'Undo') as HTMLButtonElement | undefined;

describe('the Undo line', () => {
  it('says what changed and offers one Undo press at 44px', async () => {
    const onUndo = vi.fn();
    await act(async () => { root.render(<UndoNotice undo={{ token: 't1', label: 'Forgot “You prefer trains”', expiresIn: 10_000 }} onUndo={onUndo} />); });
    expect(container.textContent).toContain('Forgot “You prefer trains”');
    expect(undoButton()!.className).toContain('min-h-11');
    await act(async () => { undoButton()!.click(); });
    expect(onUndo).toHaveBeenCalledWith('t1');
  });

  it('goes away when the time the server gave is up', async () => {
    await act(async () => { root.render(<UndoNotice undo={{ token: 't1', label: 'Saved', expiresIn: 4_000 }} onUndo={vi.fn()} />); });
    expect(undoButton()).toBeDefined();
    await act(async () => { vi.advanceTimersByTime(4_001); });
    expect(undoButton()).toBeUndefined();
    expect(container.textContent).toBe('');
  });

  it('is absent when there is nothing to undo', async () => {
    await act(async () => { root.render(<UndoNotice undo={null} onUndo={vi.fn()} />); });
    expect(container.querySelector('[role="status"]')).toBeNull();
  });
});
