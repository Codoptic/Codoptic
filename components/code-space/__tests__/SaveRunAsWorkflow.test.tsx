import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveRunAsWorkflow } from '../SaveRunAsWorkflow';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
});

const completed = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `e${i}`, kind: 'progress' as const, title: `Subagent completed: step ${i}`, status: 'success' as const, createdAt: 1 }));

describe('SaveRunAsWorkflow', () => {
  it('shows nothing for a run with fewer than two finished helpers', () => {
    act(() => root!.render(<SaveRunAsWorkflow projectRoot="/tmp/p" runId="run-1" feed={completed(1)} busy={false} />));
    expect(container!.querySelector('button')).toBeNull();
  });

  it('offers a quiet Save as workflow after two finished helpers, and opens the preview', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, suggestedName: 'run-abc123', steps: [{ id: 'explorer', does: 'Look.', mode: 'read', files: [] }] }), { status: 200 })));
    act(() => root!.render(<SaveRunAsWorkflow projectRoot="/tmp/p" runId="run-1" feed={completed(2)} busy={false} />));
    const button = [...container!.querySelectorAll('button')].find((b) => b.textContent === 'Save as workflow')!;
    expect(button).toBeDefined();
    await act(async () => button.click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container!.querySelector('section[aria-label="Save as a workflow"]')).not.toBeNull();
  });

  it('is hidden while the run is still going', () => {
    act(() => root!.render(<SaveRunAsWorkflow projectRoot="/tmp/p" runId="run-1" feed={completed(3)} busy={true} />));
    expect(container!.querySelector('button')).toBeNull();
  });
});
