import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IRNode } from '@/lib/ir/types';
import { useDiagramStore } from '@/lib/state/store';
import { NodeSnippet } from '../NodeSnippet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

function node(source: string | null): IRNode {
  return { id: 'session', name: 'Session', parentId: null, color: null, icon: null, label: null, width: null, height: null, shape: null, note: null, source };
}

function render(element: React.ReactElement): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(element));
  return container;
}

function useProject(rootPath: string | null) {
  useDiagramStore.setState({
    generatedProjects: [{ id: 'p1', name: 'Demo', dsl: '', createdAt: 0, ...(rootPath ? { source: { root: rootPath, commit: null } } : {}) }],
    activeProjectId: 'p1',
  });
}

const buttonNamed = (el: HTMLElement, name: string) => Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.getAttribute('aria-label') === name || button.textContent?.trim() === name);

describe('NodeSnippet', () => {
  it('puts Show code and Hide code on icons', async () => {
    useProject('/Users/me/repo');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ lines: [{ number: 42, text: 'export function session() {}', current: true }] }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const el = render(<NodeSnippet node={node('lib/auth/session.ts:42')} />);
    const show = buttonNamed(el, 'Show code');
    expect(show).toBeTruthy();
    expect(show?.getAttribute('aria-label')).toBe('Show code');
    expect(show?.textContent?.trim()).toBe('');
    await act(async () => {
      show!.click();
    });
    const hide = buttonNamed(el, 'Hide code');
    expect(hide).toBeTruthy();
    expect(hide?.getAttribute('aria-label')).toBe('Hide code');
    expect(hide?.textContent?.trim()).toBe('');
    expect(el.textContent).toContain('export function session() {}');
  });
});
