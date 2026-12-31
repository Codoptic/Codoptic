import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhonePluginsPage } from '../PhonePlugins';
import { CATALOGUE } from '@/lib/plugins/catalogue';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

async function render() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root?.render(<PhonePluginsPage />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return container;
}

describe('PhonePluginsPage', () => {
  it('lists connected apps with their state as a word, and says apps are added on the Mac', async () => {
    const view = {
      connected: [
        { id: 'neon', name: 'Neon', catalogue: CATALOGUE.find((app) => app.id === 'neon'), where: 'x', state: 'expired', tools: [], defaults: { read: 'allow', write: 'ask' }, agents: { code: true, tic: true } },
      ],
      catalogue: CATALOGUE,
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(view), { status: 200 })));
    const el = await render();
    expect(el.textContent).toContain('Apps are added on the Mac.');
    expect(el.querySelector('li')?.textContent).toContain('Neon');
    expect(el.querySelector('li')?.textContent).toContain('Sign in again');
  });
});
