// @vitest-environment happy-dom
/** The Pictures set-up block: the plan is read first, one yes sends the size that was read, a problem blocks the yes, Stop reaches the stop route. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PicturesSettings } from '../PicturesSettings';
import { LOCAL_ENDPOINT_MAX } from '@/lib/media/limits';

const GB = 1e9;
const plan = (over: Record<string, unknown> = {}) => ({
  model: { label: 'Z-Image Turbo on this Mac', licence: 'Apache-2.0', runtimeLicence: 'MIT', upstream: 'Tongyi-MAI/Z-Image-Turbo', runtime: 'mflux 0.25.0', community: 'a community conversion for mflux (mflux-community)' },
  variant: { level: 'q8', repo: 'mflux-community/z-image-turbo-mflux-q8', revision: '4ccff28917346aa9daae49cd3c477cf5260a242c' },
  steps: [{ id: 'install', label: 'Install mflux 0.25.0' }],
  sizeBytes: 12 * GB,
  freeBytes: 200 * GB,
  enoughSpace: true,
  downloadedBytes: 0,
  pythonVersion: '3.12.4',
  pythonOk: true,
  status: 'idle',
  error: null,
  setUp: false,
  problem: null,
  runner: { state: 'stopped', url: null },
  ...over,
});

let host: HTMLDivElement;
let root: Root;
let posts: Array<{ url: string; body: unknown }>;
let current: Record<string, unknown>;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  posts = [];
  current = plan();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
    if (url.includes('/api/pictures/settings')) return new Response(JSON.stringify({ routes: [], localEndpoint: '', monthlyPaidCapUsd: null, spentThisMonthUsd: 0, now: { ready: false, text: null, firstStep: null } }), { status: 200 });
    return new Response(JSON.stringify(current), { status: 200 });
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const buttonNamed = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) ?? null;

describe('the Pictures set-up block', () => {
  it('sends the size that was read with the one yes', async () => {
    await act(async () => root.render(<PicturesSettings />));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(host.textContent).toContain('12.0 GB');
    const yes = buttonNamed('Yes, download and set up');
    expect(yes?.disabled).toBe(false);
    await act(async () => yes!.click());
    expect(posts.find((p) => p.url === '/api/pictures/setup')?.body).toEqual({ approve: true, approvedBytes: 12 * GB });
  });

  it('does not allow a yes while there is a problem, and says what it is', async () => {
    current = plan({ problem: 'Set up needs about 14 GB free on this Mac; there is 5 GB. Free some space first.', enoughSpace: false, freeBytes: 5 * GB });
    await act(async () => root.render(<PicturesSettings />));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(buttonNamed('Yes, download and set up')?.disabled).toBe(true);
    expect(host.textContent).toContain('Free some space first.');
  });

  it('Stop reaches the stop route while the picture program runs', async () => {
    current = plan({ setUp: true, runner: { state: 'running', url: 'http://127.0.0.1:5555' } });
    await act(async () => root.render(<PicturesSettings />));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const stop = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Stop the picture program');
    expect(stop).toBeDefined();
    await act(async () => stop!.click());
    expect(posts.map((p) => p.url)).toContain('/api/pictures/setup/stop');
  });
});

describe('the plan in plain words', () => {
  it('says what it is, the size, the space left and that it stays here, with the repository only under Details', async () => {
    await act(async () => root.render(<PicturesSettings />));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const plain = [...host.querySelectorAll('p')].find((p) => p.textContent?.includes('stays on this Mac'));
    expect(plain?.textContent).toContain('12.0 GB');
    expect(plain?.textContent).toContain('200.0 GB is free');
    expect(plain?.textContent).not.toContain('mflux-community');
    const details = host.querySelector('details');
    expect(details?.textContent).toContain('mflux-community/z-image-turbo-mflux-q8');
    expect(details?.textContent).toContain('4ccff28');
  });
});

describe('the sizes shown', () => {
  it('uses decimal gigabytes, as Finder and Hugging Face do', async () => {
    const { gigabytes } = await import('../PicturesSettings');
    expect(gigabytes(12e9)).toBe('12.0 GB');
    expect(gigabytes(10.99e9)).toBe('11.0 GB');
  });

  it('stops the local runner address at the length the server keeps', async () => {
    await act(async () => root.render(<PicturesSettings />));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(host.querySelector<HTMLInputElement>('#pictures-endpoint')!.maxLength).toBe(LOCAL_ENDPOINT_MAX);
  });
});
