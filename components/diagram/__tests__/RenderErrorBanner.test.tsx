import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  vi.unstubAllGlobals();
  vi.useRealTimers();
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

  it('says AI Fix is taking a while after 45 seconds and leaves Stop available', async () => {
    const dsl = 'node Session';
    useDiagramStore.setState({ dslText: dsl, diagram: compile(dsl) });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start() {} }), { status: 200, headers: { 'content-type': 'text/event-stream' } })));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.useFakeTimers();
    act(() => root!.render(<RenderErrorBanner errors={['Parse error']} onDismiss={() => undefined} />));
    const fix = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'AI Fix');
    expect(fix).toBeTruthy();
    await act(async () => { fix!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(container.textContent).toContain('Fixing');
    expect(container.textContent).not.toContain('taking a while');
    await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
    expect(container.textContent).toContain('The model is taking a while');
    expect(Array.from(container.querySelectorAll('button')).some((button) => button.getAttribute('aria-label') === 'Stop AI Fix' || button.textContent?.trim() === 'Stop')).toBe(true);
  });
});
