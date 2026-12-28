import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorLine } from '../ErrorLine';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('ErrorLine', () => {
  it('renders nothing without a message', () => {
    expect(render(<ErrorLine message={null} />).innerHTML).toBe('');
  });

  it('is an alert in the danger tone with the message', () => {
    const el = render(<ErrorLine message="Could not save. Try again." />);
    const alert = el.querySelector('[role="alert"]')!;
    expect(alert.className).toContain('text-danger');
    expect(alert.textContent).toContain('Could not save.');
    expect(el.querySelector('button')).toBeNull();
  });

  it('offers a retry that runs the action', () => {
    const onRetry = vi.fn();
    const el = render(<ErrorLine message="Could not load." onRetry={onRetry} />);
    const button = el.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('Try again');
    act(() => button.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
