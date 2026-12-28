import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { PlanEditor } from '../PlanEditor';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('the research plan editor', () => {
  it('puts Add a question on an icon, and keeps Start research as words', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<PlanEditor questions={['How did latency change?']} busy={false} onStart={() => undefined} />));
    const add = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Add a question');
    expect(add).toBeTruthy();
    expect(add?.textContent?.trim()).toBe('');
    expect(container.textContent).toContain('Start research');
  });
});
