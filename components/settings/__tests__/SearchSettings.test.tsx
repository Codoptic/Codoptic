import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SearchSettings } from '../SearchSettings';
import { SEARXNG_ADDRESS_MAX } from '@/lib/search/limits';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const VIEW = {
  providers: [
    { id: 'exa', state: 'none', fromEnv: 0, added: 0 },
    { id: 'tavily', state: 'env', fromEnv: 1, added: 0 },
    { id: 'brave', state: 'none', fromEnv: 0, added: 0 },
    { id: 'firecrawl', state: 'none', fromEnv: 0, added: 0 },
  ],
  duckduckgo: false,
};

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

async function render(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<SearchSettings />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('SearchSettings', () => {
  it('shows where each provider key comes from, in words', async () => {
    const el = await render(vi.fn(async () => json(VIEW)));
    expect(el.textContent).toContain('Key in .env.local');
    expect(el.textContent).toContain('No key');
  });

  it('clears a typed key after saving, and never shows the key', async () => {
    const secret = 'exa-typed-secret-42';
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return json({ ...VIEW, providers: VIEW.providers.map((p) => (p.id === 'exa' ? { ...p, state: 'added', added: 1 } : p)) });
      return json(VIEW);
    });
    const el = await render(fetchMock);
    expect(el.querySelector('input[type="password"]')).toBeNull();
    act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Add a key for Exa"]')!.click());
    const input = el.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(input.getAttribute('autocomplete')).toBe('off');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, secret);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const add = Array.from(el.querySelectorAll('button')).find((b) => b.textContent === 'Add key')!;
    await act(async () => add.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual({ provider: 'exa', key: secret });
    expect(el.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe('');
    expect(el.textContent).not.toContain(secret);
    expect(el.textContent).toContain('Key saved. It is not shown again.');
  });

  it('keeps DuckDuckGo off by default and labels it experimental', async () => {
    const el = await render(vi.fn(async () => json(VIEW)));
    expect(el.textContent).toContain('experimental, unofficial');
    expect(el.querySelector<HTMLInputElement>('section[aria-label="DuckDuckGo"] input')?.checked).toBe(false);
    const ddg = Array.from(el.querySelectorAll('section')).find((s) => s.getAttribute('aria-label') === 'DuckDuckGo')!;
    expect(Array.from(ddg.querySelectorAll('button')).some((b) => b.textContent === 'Test')).toBe(false);
  });

  it('starts SearXNG from its row, and downloads the image only when that button is pressed', async () => {
    const searx = { status: { state: 'image_missing' }, enabled: false, address: '', imageMb: 101 };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/search/searxng' && init?.method === 'POST') return json({ ...searx, needsDownload: false, status: { state: 'running' } });
      if (url === '/api/search/searxng') return json(searx);
      return json(VIEW);
    });
    const el = await render(fetchMock);
    expect(el.textContent).toContain('Not downloaded yet');
    expect(el.querySelector('button[aria-label="Start SearXNG"]')).toBeNull();
    const posts = () => fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(posts()).toHaveLength(0);
    const download = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes('Download, about 101 MB'))!;
    await act(async () => download.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(JSON.parse(String((posts()[0]![1] as RequestInit).body))).toEqual({ action: 'start', download: true });
  });

  it('shows the managed SearXNG as stopped with a Start button, and no address is ever shown as a key', async () => {
    const searx = { status: { state: 'stopped' }, enabled: false, address: '', imageMb: 101 };
    const el = await render(vi.fn(async (url: string) => (url === '/api/search/searxng' ? json(searx) : json(VIEW))));
    expect(el.textContent).toContain('Stopped');
    expect(el.querySelector('button[aria-label="Start SearXNG"]')).not.toBeNull();
    expect(el.querySelector('button[aria-label="Stop SearXNG"]')).toBeNull();
    expect(el.querySelector('section[aria-label="SearXNG"] input[type="url"]')).not.toBeNull();
  });

  it('stops the SearXNG address at the length the server keeps', async () => {
    const searx = { status: { state: 'stopped' }, enabled: false, address: '', imageMb: 101 };
    const el = await render(vi.fn(async (url: string) => (url === '/api/search/searxng' ? json(searx) : json(VIEW))));
    expect(el.querySelector<HTMLInputElement>('section[aria-label="SearXNG"] input[type="url"]')!.maxLength).toBe(SEARXNG_ADDRESS_MAX);
  });
});
