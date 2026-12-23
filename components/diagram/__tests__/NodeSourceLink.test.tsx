import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { IRNode } from '@/lib/ir/types';
import { useDiagramStore } from '@/lib/state/store';
import { NodeSourceLink } from '../NodeSourceLink';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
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

describe('NodeSourceLink', () => {
  it('names the action "Open source" and links to Code Space at the file and line', () => {
    useProject('/Users/me/repo');
    const el = render(<NodeSourceLink node={node('lib/auth/session.ts:42')} />);
    const link = el.querySelector('a');
    expect(link?.textContent).toContain('Open source');
    expect(link?.getAttribute('href')).toBe('/code?root=%2FUsers%2Fme%2Frepo&file=lib%2Fauth%2Fsession.ts&line=42');
  });

  it('renders nothing for a node without a source', () => {
    useProject('/Users/me/repo');
    const el = render(<NodeSourceLink node={node(null)} />);
    expect(el.querySelector('a')).toBeNull();
  });

  it('renders nothing when the diagram has no repository to open the source in', () => {
    useProject(null);
    const el = render(<NodeSourceLink node={node('lib/auth/session.ts:42')} />);
    expect(el.querySelector('a')).toBeNull();
  });
});
