import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeDiagramEntry } from '../ChangeDiagram';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

const flush = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
});

function mount(changes: Array<{ filePath: string; beforeContent: string; deleted?: boolean }>) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<ChangeDiagramEntry projectRoot="/work/shop" projectName="Shop" changes={changes} />));
}

const button = () => container!.querySelector('button[aria-expanded]') as HTMLButtonElement;

describe('ChangeDiagramEntry', () => {
  it('renders nothing when the session has no applied changes', () => {
    mount([]);
    expect(container!.querySelector('section')).toBeNull();
  });

  it('asks the server for the change and says so when no code file changed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'empty', message: 'This run changed no code files, so there is no change to draw.' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    mount([{ filePath: 'README.md', beforeContent: 'old' }]);
    expect(button().textContent).toMatch(/See the change as a diagram/);
    await act(async () => button().click());
    await flush();
    expect(fetchMock).toHaveBeenCalledWith('/api/code-space/change-diagram', expect.objectContaining({ method: 'POST' }));
    const sent = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(sent).toEqual({ rootPath: '/work/shop', changes: [{ path: 'README.md', beforeContent: 'old', deleted: false }] });
    expect(container!.textContent).toMatch(/no code files/);
  });

  it('shows the server error without a path when the diagram cannot be built', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'The change diagram could not be built.' }), { status: 500 })));
    mount([{ filePath: 'src/a.ts', beforeContent: 'x' }]);
    await act(async () => button().click());
    await flush();
    const alert = container!.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe('The change diagram could not be built.');
  });

  it('says what to do when the change is too large to draw', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'too_large', message: 'This run changed 31 code files. A diagram can show up to 30, so open the changed files from the list instead.', changedCount: 31, limit: 30 }), { status: 200 })));
    mount([{ filePath: 'src/a.ts', beforeContent: 'x' }]);
    await act(async () => button().click());
    await flush();
    expect(container!.textContent).toMatch(/open the changed files from the list/);
  });

  it('opens the saved diagram in the editor, not on the home page', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    const graph = { status: 'ok', nodes: [], droppedNeighbours: 0, dsl: { before: 'A', after: 'A', both: 'A' } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(graph), { status: 200 })));
    mount([{ filePath: 'src/a.ts', beforeContent: 'x' }]);
    await act(async () => button().click());
    await flush();
    const open = [...container!.querySelectorAll('button')].find((item) => item.textContent === 'Open in the diagram editor')!;
    act(() => open.click());
    expect(assign).toHaveBeenCalledWith('/diagram');
  });
});
