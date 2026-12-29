import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { useDiagramStore } from '@/lib/state/store';
import { RenderErrorBanner } from '../RenderErrorBanner';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('RenderErrorBanner', () => {
  it('puts Split Layer on an icon and keeps AI Fix as words', () => {
    const dsl = 'node Session';
    useDiagramStore.setState({ dslText: dsl, diagram: compile(dsl) });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<RenderErrorBanner errors={['ELK layout failed: complexity too high']} onDismiss={() => undefined} />));
    const split = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Split Layer' || button.textContent?.trim() === 'Split Layer');
    expect(split).toBeTruthy();
    expect(split?.getAttribute('aria-label')).toBe('Split Layer');
    expect(split?.textContent?.trim()).toBe('');
    expect(container.textContent).toContain('AI Fix');
  });
});
