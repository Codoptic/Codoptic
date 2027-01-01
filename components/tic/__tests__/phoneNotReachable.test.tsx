// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TicScreen } from '../TicScreen';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function mount(fetchImpl: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(fetchImpl));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

beforeEach(() => {
  vi.useRealTimers();
});

describe('Tic says why it cannot answer', () => {
  it('a page in a desktop browser, refused as phone_only, says the page belongs on the phone', async () => {
    mount(async () => new Response(JSON.stringify({ error: { code: 'phone_only', message: 'Only a paired phone can use this address.' } }), { status: 403, headers: { 'content-type': 'application/json' } }));
    await act(async () => {
      root.render(<TicScreen endpoint="/api/phone/tic" />);
    });
    await settle();
    const text = container.textContent ?? '';
    expect(text).not.toContain('Tic did not answer');
    expect(text).toContain('Open this page on your paired phone.');
  });

  it('a Mac that is not running says so, with the step to take', async () => {
    mount(async () => {
      throw new TypeError('Failed to fetch');
    });
    await act(async () => {
      root.render(<TicScreen endpoint="/api/phone/tic" />);
    });
    await settle();
    const text = container.textContent ?? '';
    expect(text).not.toContain("Can't reach Tic just now");
    expect(text).toContain('Tic is not running on this Mac. Start Codoptic on the Mac, then try again.');
  });
});
