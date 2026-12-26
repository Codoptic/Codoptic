import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EffortPicker, ModePicker } from '../RunSettings';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderSelector(mode: 'ask' | 'plan' | 'code', onChange = vi.fn()) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(<ModePicker value={mode} onChange={onChange} />);
  });
  return { container, onChange };
}

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
  }
  container?.remove();
  root = null;
  container = null;
});

describe('ModePicker', () => {
  it('names the mode in use', () => {
    expect(renderSelector('code').container.querySelector('button')?.getAttribute('aria-label')).toBe('Mode: Code');
  });

  it('says what each mode does and changes to the one chosen', () => {
    const { container, onChange } = renderSelector('code');
    act(() => container.querySelector('button')?.click());
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
    expect(items).toHaveLength(3);
    const plan = items.find((item) => item.textContent?.includes('Plan'))!;
    expect(plan.textContent).toContain('plan to approve');
    act(() => plan.click());
    expect(onChange).toHaveBeenCalledWith('plan');
  });
});

describe('EffortPicker', () => {
  it('shows its word beside the icon, so the setting is not told by the icon alone', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<EffortPicker value="deep" onChange={vi.fn()} />);
    });
    expect(container.querySelector('button')?.textContent).toContain('Deep');
  });
});
