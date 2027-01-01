// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhoneSettings } from '../PhoneSettings';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

describe('phone access that is not set up yet', () => {
  it('says so in plain words, with the steps closed until asked for', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ configured: false, enabled: false, phones: [] }), { status: 200, headers: { 'content-type': 'application/json' } })));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<PhoneSettings />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const text = host.textContent ?? '';
    expect(text).toContain('Phone access is not set up on this Mac yet. It needs a Cloudflare account.');
    expect(text).not.toContain('whoever runs this copy');
    const details = host.querySelector('details');
    expect(details).not.toBeNull();
    expect(details!.open).toBe(false);
    expect(details!.textContent).toContain('How to set it up');
    expect(details!.textContent).toContain('node scripts/remote/setup-cloudflare.mjs');
    expect(details!.textContent).toContain('Copy command');
  });
});
