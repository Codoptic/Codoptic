import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileTree } from '../FileTree';
import type { CodeSpaceProject } from '@/lib/code-space/core';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('FileTree', () => {
  it('says a folder could not open and offers Try again next to it', () => {
    const project = { id: 'p1', name: 'App', rootPath: '/work/app' } as CodeSpaceProject;
    const loadTree = vi.fn(async () => undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <FileTree
          project={project}
          activeTab={null}
          expanded={{ 'p1:src': true }}
          setExpanded={vi.fn()}
          treeChildren={{ 'p1:': [{ name: 'src', path: 'src', type: 'dir' }] } as never}
          loadingTree={{}}
          loadTree={loadTree}
          openFile={vi.fn(async () => undefined)}
          allPaths={[]}
          revealHidden={false}
          setRevealHidden={vi.fn()}
          createFile={vi.fn()}
          createFolder={vi.fn()}
        />,
      );
    });
    expect(container.textContent).toContain('Could not open this folder.');
    const retry = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Try again' || button.textContent === 'Try again');
    act(() => retry?.click());
    expect(loadTree).toHaveBeenCalledWith(project, 'src');
  });
});
