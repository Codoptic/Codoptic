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

  it('a dropped signal says it cannot reach Codoptic, and adds the step to take only after about 30 seconds', async () => {
    vi.useFakeTimers();
    mount(async () => {
      throw new TypeError('Failed to fetch');
    });
    await act(async () => {
      root.render(<TicScreen endpoint="/api/phone/tic" />);
    });
    // Let the failed request settle without waiting on the real clock.
    for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve(); });
    const text = () => container.textContent ?? '';
    expect(text()).toContain("Can't reach Codoptic on your Mac. Trying again.");
    expect(text()).not.toContain('Check that Codoptic is open');
    expect(text()).not.toContain('Tic is not running');
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(text()).toContain('Check that Codoptic is open and the Mac is awake.');
    vi.useRealTimers();
  });
});
