// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TicScreen } from '../TicScreen';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // Opened directly in a desktop browser: the phone gateway refuses the page's requests because they do not come from the phone link.
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'wrong_origin', message: 'That did not come from the Codoptic page.' } }), { status: 403, headers: { 'content-type': 'application/json' } })));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('Tic on a page opened directly, not from the phone link', () => {
  it('says the page opens from the link on the phone, and where to find it', async () => {
    await act(async () => {
      root.render(<TicScreen endpoint="/api/phone/tic" />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const text = container.textContent ?? '';
    expect(text).not.toContain('Tic did not answer');
    expect(text).toContain("This page opens from your phone's own link.");
    expect(text).toContain('On your Mac, open Codoptic, then Settings, then Phone, and scan the code.');
  });
});
