import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { FolderMergeBanner } from '../FolderMergeBanner';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.unstubAllGlobals());

it('shows a merge a run left unfinished as soon as the run ends', async () => {
  let operation: 'merge' | null = null;
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, operation })));
  const box = document.createElement('div');
  const root = createRoot(box);
  await act(async () => root.render(<FolderMergeBanner projectRoot="/p" running />));
  expect(box.textContent).toBe('');
  operation = 'merge';
  await act(async () => root.render(<FolderMergeBanner projectRoot="/p" running={false} />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(box.textContent).toContain('A merge is unfinished in your project folder.');
  act(() => root.unmount());
});
