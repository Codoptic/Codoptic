import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangesSheet } from '../ChangesSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('changed files on the phone', () => {
  let root: Root;
  let host: HTMLDivElement;
  let bodies: Array<Record<string, unknown>>;
  beforeEach(() => {
    bodies = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        bodies.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true, said: 'Kept. The rest still wait.' });
      }
      if (String(url).includes('/changes')) {
        return Response.json({
          waiting: true,
          more: 0,
          files: [{ path: 'a.txt', added: 2, removed: 2, diff: '@@ -1,7 +1,7 @@\n-line 3\n+three\n@@ -28,7 +28,7 @@\n-line 30\n+thirty\n', now: 'undone', hunks: [{ id: 'hunk:0', header: '@@ -1,7 +1,7 @@', on: false }, { id: 'hunk:1', header: '@@ -28,7 +28,7 @@', on: false }] }],
        });
      }
      return Response.json({});
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  it('keeps one waiting file without deciding the rest', async () => {
    await act(async () => root.render(<ChangesSheet runId="r" canSay live onClose={() => {}} onSaid={() => {}} />));
    const open = [...document.querySelectorAll('button')].find((node) => node.textContent?.includes('a.txt'));
    if (open?.getAttribute('aria-expanded') !== 'true') await act(async () => open?.click());
    const keep = document.querySelector('button[aria-label="Keep this file"]');
    expect(keep).toBeTruthy();
    await act(async () => (keep as HTMLButtonElement).click());
    expect(bodies).toEqual([expect.objectContaining({ do: 'file', runId: 'r', path: 'a.txt', undo: false })]);
  });

  it('keeps one part of a waiting file', async () => {
    await act(async () => root.render(<ChangesSheet runId="r" canSay live onClose={() => {}} onSaid={() => {}} />));
    const open = [...document.querySelectorAll('button')].find((node) => node.textContent?.includes('a.txt'));
    if (open?.getAttribute('aria-expanded') !== 'true') await act(async () => open?.click());
    const keep = document.querySelector('button[aria-label="Keep part 2"]');
    expect(keep).toBeTruthy();
    await act(async () => (keep as HTMLButtonElement).click());
    expect(bodies).toEqual([expect.objectContaining({ do: 'hunk', runId: 'r', path: 'a.txt', hunk: 'hunk:1', undo: false })]);
  });
});
