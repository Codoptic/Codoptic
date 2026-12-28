import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { IREdge } from '@/lib/ir/types';
import { useDiagramStore } from '@/lib/state/store';
import { EdgeInspector } from '../EdgeInspector';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const edge: IREdge = { id: 'e1', source: 'a', target: 'b', kind: 'fwd', label: null, color: null, style: null };

describe('EdgeInspector', () => {
  it('puts Straighten on an icon when the line has bends', () => {
    useDiagramStore.setState({
      diagram: {
        meta: { kind: 'flow', title: 'Demo', source: '' },
        groups: [],
        nodes: [
          { id: 'a', name: 'A', parentId: null, color: null, icon: null, label: null, width: null, height: null, shape: null, note: null },
          { id: 'b', name: 'B', parentId: null, color: null, icon: null, label: null, width: null, height: null, shape: null, note: null },
        ],
        edges: [edge],
        roots: ['a', 'b'],
        diagnostics: [],
      } as never,
      overrides: { nodes: {}, groups: {}, edges: { e1: { bends: [{ x: 1, y: 2 }] } } },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<EdgeInspector edge={edge} />));
    const straighten = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Straighten' || button.textContent?.trim() === 'Straighten');
    expect(straighten).toBeTruthy();
    expect(straighten?.getAttribute('aria-label')).toBe('Straighten');
    expect(straighten?.textContent?.trim()).toBe('');
  });
});
